use crate::float_exp::{ComplexExp, FloatExp};
use crate::layout::{DeepBLANode, MAX_BLA_LEVELS};
use crate::nucleus::{ComplexExp64, FloatExp64};
use crate::orbit::ReferenceOrbit;

/// Conservative validity epsilon for single-precision (`f32`) BLA linearity:
/// A 1-step skip drops `dz^2` relative to `2 * Z_n * dz`, so requiring
/// `|dz| < BLA_EPSILON * |Z_n|` bounds the relative nonlinear error below ~`2^-22`.
const BLA_EPSILON_EXP: i32 = -22;

#[derive(Debug, Clone)]
pub struct BLATable {
    /// Flat binary tree of BLA nodes across levels `0 .. level_offsets.len()`,
    /// optionally followed by `cycle_bla_levels` power-of-two periodic cycle-doubling
    /// nodes starting at `cycle_bla_offset`.
    pub nodes: Vec<DeepBLANode>,
    /// Starting index in `nodes` for each level `l` (step size `2^l`).
    pub level_offsets: Vec<u32>,
    /// Start index of the reference limit cycle (valid when `cycle_bla_levels > 0`).
    pub cycle_start: u32,
    /// Starting index in `nodes` for the periodic cycle-doubling ladder (`steps = p * 2^k`).
    pub cycle_bla_offset: u32,
    /// Number of levels in the periodic cycle-doubling ladder (`0` if non-periodic or cycle contains zero).
    pub cycle_bla_levels: u32,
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

#[derive(Clone, Copy)]
struct BuildNode64 {
    a: ComplexExp64,
    b: ComplexExp64,
    r: FloatExp64,
    steps: u32,
}

impl BuildNode64 {
    #[inline]
    fn to_layout(self) -> DeepBLANode {
        let a = ComplexExp::from_float_exps(
            FloatExp::normalize(self.a.re.m as f32, self.a.re.exp),
            FloatExp::normalize(self.a.im.m as f32, self.a.im.exp),
        );
        let b = ComplexExp::from_float_exps(
            FloatExp::normalize(self.b.re.m as f32, self.b.re.exp),
            FloatExp::normalize(self.b.im.m as f32, self.b.im.exp),
        );
        let r_sq64 = self.r.mul(self.r);
        let r_sq = FloatExp::normalize(r_sq64.m as f32, r_sq64.exp);
        DeepBLANode {
            a_re: a.re,
            a_im: a.im,
            a_exp: a.exp,
            steps: self.steps,
            b_re: b.re,
            b_im: b.im,
            b_exp: b.exp,
            r_sq_exp: r_sq.exp,
            r_sq_m: r_sq.m,
            pad1: 0,
            pad2: 0,
            pad3: 0,
        }
    }
}

#[inline]
fn merge_nodes_64(
    x: BuildNode64,
    y: BuildNode64,
    max_dc: FloatExp64,
    is_julia: bool,
) -> BuildNode64 {
    let steps = x.steps + y.steps;
    if x.r.is_zero() || y.r.is_zero() || x.a.is_zero() {
        return BuildNode64 {
            a: ComplexExp64::ZERO,
            b: ComplexExp64::ZERO,
            r: FloatExp64::ZERO,
            steps,
        };
    }

    let a = y.a.mul(x.a);
    let b = if is_julia {
        ComplexExp64::ZERO
    } else {
        y.a.mul(x.b).add(y.b)
    };

    let bx_dc = if is_julia || max_dc.is_zero() || x.b.is_zero() {
        FloatExp64::ZERO
    } else {
        x.b.norm().mul(max_dc)
    };

    let numer = y.r.sub(bx_dc);
    let r = if numer.m <= 0.0 {
        FloatExp64::ZERO
    } else {
        let r_from_y = numer.div(x.a.norm());
        if x.r.lt(r_from_y) {
            x.r
        } else {
            r_from_y
        }
    };

    BuildNode64 { a, b, r, steps }
}

/// Build a power-of-two periodic cycle-doubling BLA ladder over a non-zero reference limit cycle
/// in 53-bit `ComplexExp64` precision so repeated squaring (`A^(2^k)`) avoids amplifying `f32`
/// quantization error, rounding each level to `DeepBLANode` (`f32`) only at the end.
fn build_cycle_bla_ladder(
    orbit: &ReferenceOrbit,
    max_iter: u32,
    max_dc: FloatExp,
    is_julia: bool,
) -> Vec<DeepBLANode> {
    if orbit.cycle_period == 0 || max_iter == 0 {
        return Vec::new();
    }
    let start = orbit.cycle_start as usize;
    let end = start.saturating_add(orbit.cycle_period as usize);
    if end > orbit.points.len() || start >= end {
        return Vec::new();
    }

    let cycle_f64: Vec<ComplexExp64> =
        if orbit.cycle_points_f64.len() == orbit.cycle_period as usize {
            orbit.cycle_points_f64.clone()
        } else {
            orbit.points[start..end]
                .iter()
                .map(|z| ComplexExp64 {
                    re: FloatExp64::normalize(z.re as f64, z.exp),
                    im: FloatExp64::normalize(z.im as f64, z.exp),
                })
                .collect()
        };

    if cycle_f64.iter().any(|z| z.is_zero()) {
        return Vec::new();
    }

    let max_dc_64 = FloatExp64::from_float_exp(max_dc);
    let b_leaf = if is_julia {
        ComplexExp64::ZERO
    } else {
        ComplexExp64::ONE
    };

    let make_leaf = |z: ComplexExp64| BuildNode64 {
        a: z.scale_2(1),
        b: b_leaf,
        r: z.norm().scale_2(BLA_EPSILON_EXP),
        steps: 1,
    };

    // Compose one full traversal of the cycle (steps = cycle_period).
    let mut acc = make_leaf(cycle_f64[0]);
    for &z in &cycle_f64[1..] {
        acc = merge_nodes_64(acc, make_leaf(z), max_dc_64, is_julia);
        if acc.r.is_zero() {
            return Vec::new();
        }
    }
    if acc.r.is_zero() || acc.steps > max_iter {
        return Vec::new();
    }

    let mut ladder = Vec::with_capacity(MAX_BLA_LEVELS);
    ladder.push(acc.to_layout());

    // Repeatedly double the cycle node in f64: M_k = merge_nodes_64(M_{k-1}, M_{k-1}).
    while ladder.len() < MAX_BLA_LEVELS {
        let Some(next_steps) = acc.steps.checked_mul(2) else {
            break;
        };
        if next_steps > max_iter {
            break;
        }
        let doubled = merge_nodes_64(acc, acc, max_dc_64, is_julia);
        if doubled.r.is_zero() {
            break;
        }
        ladder.push(doubled.to_layout());
        acc = doubled;
    }

    ladder
}

/// Build an $O(N)$ linear BLA binary tree over a reference orbit `Z[0..N]`,
/// plus an optional $O(\log \text{max\_iter})$ periodic cycle-doubling ladder
/// when `orbit.cycle_period > 0` and the cycle contains no zero points.
///
/// - `max_dc`: maximum `|dc|` across the viewport (`FloatExp::ZERO` for Julia sets where `dc = 0`).
/// - `is_julia`: when true, sets `B = 0` (since `dc = 0` for Julia sets).
pub fn build_bla_table(
    orbit: &ReferenceOrbit,
    max_dc: FloatExp,
    is_julia: bool,
    max_iter: u32,
) -> BLATable {
    let n = orbit.points.len();
    if n == 0 {
        return BLATable {
            nodes: Vec::new(),
            level_offsets: Vec::new(),
            cycle_start: 0,
            cycle_bla_offset: 0,
            cycle_bla_levels: 0,
            orbit_len: 0,
        };
    }

    let mut level_offsets = Vec::new();
    let mut flat_nodes = Vec::with_capacity(n * 2 + MAX_BLA_LEVELS);

    // Level 0: single-step linearizations at each reference point Z_i.
    let b_leaf = if is_julia {
        ComplexExp::ZERO
    } else {
        ComplexExp::ONE
    };

    let mut current_level: Vec<BuildNode> = Vec::with_capacity(n);
    for (i, &z) in orbit.points.iter().enumerate() {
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

    let cycle_ladder = build_cycle_bla_ladder(orbit, max_iter, max_dc, is_julia);
    let cycle_bla_offset = flat_nodes.len() as u32;
    let cycle_bla_levels = cycle_ladder.len() as u32;
    flat_nodes.extend(cycle_ladder);

    BLATable {
        nodes: flat_nodes,
        level_offsets,
        cycle_start: orbit.cycle_start,
        cycle_bla_offset,
        cycle_bla_levels,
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

/// Provably forward-invariant contraction disk around a detected reference limit cycle.
///
/// When `ref_iter == cycle_start`, `|dz|^2 < r_sq`, and (for Mandelbrot) `|dc|^2 <= max_dc_sq`,
/// the `cycle_period`-step return map contracts `|dz|` strictly inside `sqrt(r_sq)` without
/// violating BLA linearization or escaping, so the pixel is provably in the interior.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InteriorTrap {
    pub r_sq: FloatExp,
    pub max_dc_sq: FloatExp,
}

impl InteriorTrap {
    pub const NONE: Self = Self {
        r_sq: FloatExp::ZERO,
        max_dc_sq: FloatExp::ZERO,
    };
}

/// Compute a provably forward-invariant Banach contraction interior trap over a detected
/// reference limit cycle `orbit[cycle_start .. cycle_start + cycle_period]`.
///
/// Handles both cycle classes cleanly:
/// 1. **Non-zero attracting cycles** (`Z_i != 0` for all `i` in the cycle, e.g. off-nucleus
///    hyperbolic points and attracting Julia cycles).
/// 2. **Superattracting cycles containing `Z[cycle_start] == 0`** (Mandelbrot minibrot nuclei
///    and critical Julia cycles), bounding the exact quadratic step `dz_1 = dz_0^2 + dc`
///    analytically into the pure-`A` linear BLA over the remaining `p - 1` non-zero steps.
pub fn compute_interior_trap(
    orbit: &[ComplexExp],
    cycle_start: u32,
    cycle_period: u32,
    viewport_max_dc: FloatExp,
    is_julia: bool,
) -> InteriorTrap {
    if cycle_period == 0 {
        return InteriorTrap::NONE;
    }
    let start = cycle_start as usize;
    let end = start.saturating_add(cycle_period as usize);
    if end > orbit.len() || start >= end {
        return InteriorTrap::NONE;
    }
    if !is_julia && viewport_max_dc.is_zero() {
        return InteriorTrap::NONE;
    }

    let cycle = &orbit[start..end];

    // Check if any step after cycle[0] is zero (cannot safely linearize).
    if cycle[1..].iter().any(|z| z.is_zero()) {
        return InteriorTrap::NONE;
    }

    if cycle[0].is_zero() {
        // Class 2: Superattracting cycle starting at Z[cycle_start] == 0.
        if cycle.len() == 1 {
            // Period-1 nucleus (c = 0): exact step dz_1 = dz_0^2 + dc.
            // R_0 = 0.25, trap_max_dc <= 0.125 => R_0^2 + trap_max_dc <= 0.1875 < 0.25 = R_0.
            let r0 = FloatExp::from_f32(0.25);
            if is_julia {
                return InteriorTrap {
                    r_sq: r0.mul(r0),
                    max_dc_sq: FloatExp::ZERO,
                };
            }
            let trap_max_dc = viewport_max_dc.min(FloatExp::from_f32(0.125));
            if trap_max_dc.is_zero() {
                return InteriorTrap::NONE;
            }
            return InteriorTrap {
                r_sq: r0.mul(r0),
                max_dc_sq: trap_max_dc.mul(trap_max_dc),
            };
        }

        // Period p > 1: compose pure-A linear BLA over the p - 1 non-zero steps cycle[1..].
        let mut a_acc = ComplexExp::ONE;
        let mut b_acc = ComplexExp::ZERO;
        let mut r_rest: Option<FloatExp> = None;
        let mut max_dc_inter: Option<FloatExp> = None;

        for &z in &cycle[1..] {
            let r_k = z.abs().scale_2(BLA_EPSILON_EXP);
            let a_abs = a_acc.abs();
            if r_k.is_zero() || a_abs.is_zero() {
                return InteriorTrap::NONE;
            }
            let r_here = r_k.div(a_abs);
            r_rest = Some(match r_rest {
                Some(prev) => prev.min(r_here),
                None => r_here,
            });

            if !is_julia && !b_acc.is_zero() {
                let dc_here = r_k.scale_2(-1).div(b_acc.abs());
                max_dc_inter = Some(match max_dc_inter {
                    Some(prev) => prev.min(dc_here),
                    None => dc_here,
                });
            }

            let a_step = z.scale_2(1); // 2 * Z_k
            a_acc = a_step.mul(a_acc);
            if !is_julia {
                b_acc = a_step.mul(b_acc).add(ComplexExp::ONE);
            }
        }

        let r_rest = match r_rest {
            Some(r) if !r.is_zero() => r,
            _ => return InteriorTrap::NONE,
        };
        let a_rest_abs = a_acc.abs();
        let b_rest_abs = b_acc.abs();
        if a_rest_abs.is_zero() {
            return InteriorTrap::NONE;
        }

        // Bound exact quadratic step dz_1 = dz_0^2 + dc:
        // R_0 = min(sqrt(0.25 * R_rest), 0.25 / max(|A_rest|, 1.0))
        // => R_0^2 <= 0.25 * R_rest and |A_rest| * R_0^2 <= 0.25 * R_0.
        let r_from_rest = r_rest.scale_2(-2).sqrt();
        let r_from_a = FloatExp::from_f32(0.25).div(a_rest_abs.max(FloatExp::ONE));
        let r0 = r_from_rest.min(r_from_a);
        if r0.is_zero() {
            return InteriorTrap::NONE;
        }

        if is_julia {
            return InteriorTrap {
                r_sq: r0.mul(r0),
                max_dc_sq: FloatExp::ZERO,
            };
        }

        // Solve trap_max_dc = min(viewport_max_dc, max_dc_inter, 0.25 * R_rest, 0.25 * R_0 / (|A_rest| + |B_rest|)).
        let mut trap_max_dc = viewport_max_dc.min(r_rest.scale_2(-2));
        if let Some(dc_i) = max_dc_inter {
            trap_max_dc = trap_max_dc.min(dc_i);
        }
        let denom = a_rest_abs.add(b_rest_abs);
        if !denom.is_zero() {
            trap_max_dc = trap_max_dc.min(r0.scale_2(-2).div(denom));
        }
        if trap_max_dc.is_zero() {
            return InteriorTrap::NONE;
        }

        return InteriorTrap {
            r_sq: r0.mul(r0),
            max_dc_sq: trap_max_dc.mul(trap_max_dc),
        };
    }

    // Class 1: Non-zero attracting cycle (Z_i != 0 for all i in cycle).
    let mut a_acc = ComplexExp::ONE;
    let mut b_acc = ComplexExp::ZERO;
    let mut r_pure: Option<FloatExp> = None;
    let mut max_dc_inter: Option<FloatExp> = None;

    for &z in cycle {
        let r_k = z.abs().scale_2(BLA_EPSILON_EXP);
        let a_abs = a_acc.abs();
        if r_k.is_zero() || a_abs.is_zero() {
            return InteriorTrap::NONE;
        }
        let r_here = r_k.div(a_abs);
        r_pure = Some(match r_pure {
            Some(prev) => prev.min(r_here),
            None => r_here,
        });

        if !is_julia && !b_acc.is_zero() {
            let dc_here = r_k.scale_2(-1).div(b_acc.abs());
            max_dc_inter = Some(match max_dc_inter {
                Some(prev) => prev.min(dc_here),
                None => dc_here,
            });
        }

        let a_step = z.scale_2(1); // 2 * Z_k
        a_acc = a_step.mul(a_acc);
        if !is_julia {
            b_acc = a_step.mul(b_acc).add(ComplexExp::ONE);
        }
    }

    let r_pure = match r_pure {
        Some(r) if !r.is_zero() => r,
        _ => return InteriorTrap::NONE,
    };

    let a_cycle_abs = a_acc.abs();
    let contraction_limit = FloatExp::from_f32(0.9);
    if !a_cycle_abs.lt(contraction_limit) {
        return InteriorTrap::NONE;
    }

    // Half the radius budget absorbs dz, half absorbs dc.
    let r_trap = r_pure.scale_2(-1);
    if r_trap.is_zero() {
        return InteriorTrap::NONE;
    }

    if is_julia {
        return InteriorTrap {
            r_sq: r_trap.mul(r_trap),
            max_dc_sq: FloatExp::ZERO,
        };
    }

    let mut trap_max_dc = viewport_max_dc;
    if let Some(dc_i) = max_dc_inter {
        trap_max_dc = trap_max_dc.min(dc_i);
    }
    let b_cycle_abs = b_acc.abs();
    if !b_cycle_abs.is_zero() {
        let margin = FloatExp::ONE.sub(a_cycle_abs);
        if margin.m <= 0.0 {
            return InteriorTrap::NONE;
        }
        let dc_contract = margin.scale_2(-1).mul(r_trap).div(b_cycle_abs);
        trap_max_dc = trap_max_dc.min(dc_contract);
    }
    if trap_max_dc.is_zero() {
        return InteriorTrap::NONE;
    }

    InteriorTrap {
        r_sq: r_trap.mul(r_trap),
        max_dc_sq: trap_max_dc.mul(trap_max_dc),
    }
}

impl BLATable {
    /// Look up the largest valid aligned BLA node at reference index `ref_iter`
    /// given current `|dz|^2`, remaining iteration budget, and whether an exact
    /// landing at `self.orbit_len` is allowed (true for periodic reference orbits
    /// that wrap to `cycle_start` upon reaching `orbit_len`).
    #[inline]
    pub fn lookup(
        &self,
        ref_iter: usize,
        dz_norm_sq: FloatExp,
        remaining_iter: u32,
        allow_exact_end: bool,
    ) -> Option<&DeepBLANode> {
        // 1. Periodic cycle-doubling ladder when positioned at cycle_start.
        if allow_exact_end && self.cycle_bla_levels > 0 && ref_iter == self.cycle_start as usize {
            let base = self.cycle_bla_offset as usize;
            for level in (0..self.cycle_bla_levels as usize).rev() {
                let node = &self.nodes[base + level];
                if node.steps > remaining_iter {
                    continue;
                }
                let r_sq = FloatExp {
                    m: node.r_sq_m,
                    exp: node.r_sq_exp,
                };
                if !r_sq.is_zero() && dz_norm_sq.lt(r_sq) {
                    return Some(node);
                }
            }
        }

        // 2. Standard binary-tree BLA lookup along the non-repeating prefix / orbit body.
        if ref_iter == 0 || ref_iter >= self.orbit_len || self.level_offsets.is_empty() {
            return None;
        }
        let max_level = (ref_iter.trailing_zeros() as usize).min(self.level_offsets.len() - 1);
        for level in (0..=max_level).rev() {
            let steps = 1usize << level;
            let past_end = if allow_exact_end {
                ref_iter + steps > self.orbit_len
            } else {
                ref_iter + steps >= self.orbit_len
            };
            if (steps as u32) > remaining_iter || past_end {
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
