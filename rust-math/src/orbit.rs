use crate::fixed::Fixed;
use crate::float_exp::ComplexExp;

/// Escape radius squared (`16^2 = 256.0`) matching Apeiron's smooth-iteration / DE shaders.
pub const ESCAPE_RADIUS_SQ: f64 = 256.0;

#[derive(Debug, Clone)]
pub struct ReferenceOrbit {
    /// Reference orbit points `Z_0, Z_1, ..., Z_{len-1}` in `ComplexExp` format.
    pub points: Vec<ComplexExp>,
    /// Whether the reference orbit escaped before `max_iter`.
    pub escaped: bool,
    /// Iteration at which the orbit escaped (or `max_iter` if bounded).
    pub escaped_iter: u32,
}

/// Compute a single arbitrary-precision reference orbit:
/// `Z_{n+1} = Z_n^2 + C` starting from `(z0_r, z0_i)` for up to `max_iter` steps.
///
/// Uses 2 real multiplications per iteration (`(x+y)(x-y)` and `2xy`) with zero
/// inner-loop heap allocations.
pub fn compute_reference_orbit(
    z0_r: &Fixed,
    z0_i: &Fixed,
    c_r: &Fixed,
    c_i: &Fixed,
    max_iter: u32,
) -> ReferenceOrbit {
    let frac_limbs = c_r.frac_limbs();
    let total_limbs = frac_limbs + 1;

    let mut zx = z0_r.clone();
    let mut zy = z0_i.clone();

    // Reusable scratch buffers (zero heap allocations inside the loop).
    let mut sum_xy = Fixed::zero(frac_limbs);
    let mut diff_xy = Fixed::zero(frac_limbs);
    let mut next_x = Fixed::zero(frac_limbs);
    let mut next_y = Fixed::zero(frac_limbs);
    let mut scratch = vec![0u32; 2 * total_limbs];

    let mut points = Vec::with_capacity((max_iter as usize).min(65536));
    let mut escaped = false;
    let mut escaped_iter = max_iter;

    for iter in 0..max_iter {
        let z_fe = ComplexExp::from_float_exps(zx.to_float_exp(), zy.to_float_exp());
        points.push(z_fe);

        // Fast escape check using top limbs (~53 bits).
        let x_approx = zx.to_f64_approx();
        let y_approx = zy.to_f64_approx();
        if x_approx * x_approx + y_approx * y_approx > ESCAPE_RADIUS_SQ {
            escaped = true;
            escaped_iter = iter;
            break;
        }

        // next_x = (zx + zy) * (zx - zy) + c_r
        Fixed::add_into(&zx, &zy, &mut sum_xy);
        Fixed::sub_into(&zx, &zy, &mut diff_xy);
        Fixed::mul_into(&sum_xy, &diff_xy, &mut next_x, &mut scratch);

        // next_y = 2 * zx * zy + c_i
        Fixed::mul_into(&zx, &zy, &mut next_y, &mut scratch);
        next_y.shl1_in_place();

        Fixed::add_into(&next_x, c_r, &mut zx);
        Fixed::add_into(&next_y, c_i, &mut zy);
    }

    ReferenceOrbit {
        points,
        escaped,
        escaped_iter,
    }
}

/// Compute a Mandelbrot reference orbit starting at the critical point `Z_0 = 0`.
pub fn compute_mandelbrot_orbit(c_r: &Fixed, c_i: &Fixed, max_iter: u32) -> ReferenceOrbit {
    let frac_limbs = c_r.frac_limbs();
    let zero = Fixed::zero(frac_limbs);
    compute_reference_orbit(&zero, &zero, c_r, c_i, max_iter)
}

/// Compute both orbits needed for deep-zoom Julia rendering with inline Zhuoran rebasing:
/// 1. `primary`: starts at `Z_0 = (z0_r, z0_i)`
/// 2. `critical`: starts at `W_0 = 0` (used as the inline rebase target when `|Z + dz| < |dz|`)
pub fn compute_julia_orbits(
    z0_r: &Fixed,
    z0_i: &Fixed,
    c_r: &Fixed,
    c_i: &Fixed,
    max_iter: u32,
) -> (ReferenceOrbit, ReferenceOrbit) {
    let primary = compute_reference_orbit(z0_r, z0_i, c_r, c_i, max_iter);
    let critical = compute_mandelbrot_orbit(c_r, c_i, max_iter);
    (primary, critical)
}
