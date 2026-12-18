use crate::float_exp::{ComplexExp, FloatExp};
use crate::layout::{DeepBLANode, MAX_BLA_LEVELS};

/// Conservative validity epsilon for single-precision (`f32`) BLA linearity:
/// A 1-step skip drops `dz^2` relative to `2 * Z_n * dz`, so requiring
/// `|dz| < BLA_EPSILON * |Z_n|` bounds the relative nonlinear error below ~`2^-22`.
const BLA_EPSILON_EXP: i32 = -22;

#[derive(Debug, Clone)]
pub struct BLATable {
    /// Flat binary tree of BLA nodes across levels `0 .. level_offsets.len()`.
    pub nodes: Vec<DeepBLANode>,
    /// Starting index in `nodes` for each level `l` (step size `2^l`).
    pub level_offsets: Vec<u32>,
    /// Number of valid orbit points covered by level 0.
    pub orbit_len: usize,
}

/// Internal representation with `r` (radius, not squared) during bottom-up construction.
#[derive(Clone, Copy)]
struct BuildNode {
    a: ComplexExp,
    b: ComplexExp,
    r: FloatExp,
    steps: u32,
}

impl BuildNode {
    #[inline]
    fn to_layout(self) -> DeepBLANode {
        let r_sq = self.r.mul(self.r);
        DeepBLANode {
            a_re: self.a.re,
            a_im: self.a.im,
            a_exp: self.a.exp,
            steps: self.steps,
            b_re: self.b.re,
            b_im: self.b.im,
            b_exp: self.b.exp,
            r_sq_exp: r_sq.exp,
            r_sq_m: r_sq.m,
            pad1: 0,
            pad2: 0,
            pad3: 0,
        }
    }
}

/// Build an $O(N)$ linear BLA binary tree over a reference orbit `Z[0..N]`.
///
/// - `max_dc`: maximum `|dc|` across the viewport (`FloatExp::ZERO` for Julia sets where `dc = 0`).
/// - `is_julia`: when true, sets `B = 0` (since `dc = 0` for Julia sets).
pub fn build_bla_table(orbit: &[ComplexExp], max_dc: FloatExp, is_julia: bool) -> BLATable {
    let n = orbit.len();
    if n == 0 {
        return BLATable {
            nodes: Vec::new(),
            level_offsets: Vec::new(),
            orbit_len: 0,
        };
    }

    let mut level_offsets = Vec::new();
    let mut flat_nodes = Vec::with_capacity(n * 2);

    // Level 0: single-step linearizations at each reference point Z_i.
    let b_leaf = if is_julia {
        ComplexExp::ZERO
    } else {
        ComplexExp::ONE
    };

    let mut current_level: Vec<BuildNode> = Vec::with_capacity(n);
    for (i, &z) in orbit.iter().enumerate() {
        let a = z.scale_2(1); // 2 * Z_i
                              // Never allow BLA to skip from index 0 (critical point / start) or zero Z_i.
        let r = if i == 0 || z.is_zero() {
            FloatExp::ZERO
        } else {
            z.abs().scale_2(BLA_EPSILON_EXP)
        };
        current_level.push(BuildNode {
            a,
            b: b_leaf,
            r,
            steps: 1,
        });
    }

    level_offsets.push(0u32);
    for node in &current_level {
        flat_nodes.push(node.to_layout());
    }

    // Build levels 1 .. MAX_BLA_LEVELS bottom-up by merging adjacent pairs (x, y).
    let mut level = 1usize;
    while current_level.len() >= 2 && level < MAX_BLA_LEVELS {
        let next_len = current_level.len() / 2;
        let mut next_level = Vec::with_capacity(next_len);

        for j in 0..next_len {
            let x = current_level[2 * j];
            let y = current_level[2 * j + 1];

            let merged = merge_nodes(x, y, max_dc, is_julia);
            next_level.push(merged);
        }

        level_offsets.push(flat_nodes.len() as u32);
        for node in &next_level {
            flat_nodes.push(node.to_layout());
        }

        current_level = next_level;
        level += 1;
    }

    BLATable {
        nodes: flat_nodes,
        level_offsets,
        orbit_len: n,
    }
}

#[inline]
fn merge_nodes(x: BuildNode, y: BuildNode, max_dc: FloatExp, is_julia: bool) -> BuildNode {
    let steps = x.steps + y.steps;

    // If either child has zero validity radius or A_x is zero, the merged node cannot be skipped safely.
    if x.r.is_zero() || y.r.is_zero() || x.a.is_zero() {
        return BuildNode {
            a: ComplexExp::ZERO,
            b: ComplexExp::ZERO,
            r: FloatExp::ZERO,
            steps,
        };
    }

    // A_xy = A_y * A_x
    let a = y.a.mul(x.a);
    // B_xy = A_y * B_x + B_y (0 for Julia)
    let b = if is_julia {
        ComplexExp::ZERO
    } else {
        y.a.mul(x.b).add(y.b)
    };

    // Conservative validity radius:
    // Need |dz_x| < R_x  AND  |A_x| * |dz_x| + |B_x| * |dc|_max < R_y
    // => |dz_x| < min(R_x, max(0, (R_y - |B_x| * |dc|_max) / |A_x|))
    let bx_dc = if is_julia || max_dc.is_zero() || x.b.is_zero() {
        FloatExp::ZERO
    } else {
        x.b.abs().mul(max_dc)
    };

    let numer = y.r.sub(bx_dc);
    let r = if numer.m <= 0.0 {
        FloatExp::ZERO
    } else {
        let r_from_y = numer.div(x.a.abs());
        x.r.min(r_from_y)
    };

    BuildNode { a, b, r, steps }
}

impl BLATable {
    /// Look up the largest valid aligned BLA node at reference index `ref_iter`
    /// given current `|dz|^2`, remaining reference steps, and remaining iteration budget.
    #[inline]
    pub fn lookup(
        &self,
        ref_iter: usize,
        dz_norm_sq: FloatExp,
        remaining_iter: u32,
    ) -> Option<&DeepBLANode> {
        if ref_iter == 0 || ref_iter >= self.orbit_len || self.level_offsets.is_empty() {
            return None;
        }
        let max_level = (ref_iter.trailing_zeros() as usize).min(self.level_offsets.len() - 1);
        for level in (0..=max_level).rev() {
            let steps = 1usize << level;
            if (steps as u32) > remaining_iter || ref_iter + steps >= self.orbit_len {
                continue;
            }
            let idx = (self.level_offsets[level] as usize) + (ref_iter >> level);
            let node = &self.nodes[idx];
            let r_sq = FloatExp {
                m: node.r_sq_m,
                exp: node.r_sq_exp,
            };
            if !r_sq.is_zero() && dz_norm_sq.lt(r_sq) {
                return Some(node);
            }
        }
        None
    }

    /// Pack all `DeepBLANode`s into raw `u32` words for zero-copy WebGPU storage upload.
    pub fn pack_nodes_u32(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.nodes.len() * crate::layout::DEEP_BLA_NODE_WORDS);
        for node in &self.nodes {
            node.push_u32s(&mut out);
        }
        out
    }
}
