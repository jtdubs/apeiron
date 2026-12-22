use wasm_bindgen::prelude::*;

pub mod bla;
pub mod fixed;
pub mod float_exp;
pub mod misiurewicz;
pub mod nucleus;
pub mod oracle;
pub mod orbit;

#[path = "generated/layout.rs"]
pub mod layout;

use crate::bla::{build_bla_table, compute_interior_trap};
use crate::fixed::{frac_limbs_for_zoom, Fixed};
use crate::float_exp::FloatExp;
use crate::misiurewicz::find_misiurewicz;
use crate::nucleus::{find_minibrot_nucleus, refine_minibrot_nucleus};
use crate::oracle::evaluate_grid_oracle;
use crate::orbit::{
    compute_max_dc_expmap, compute_max_dc_for_offset, select_smart_reference, ReferenceOrbit,
};

/// Fold a `FloatExp` pan delta (`delta_m * 2^delta_exp`, full 53-bit `f64` mantissa)
/// into an arbitrary-precision decimal anchor string, formatted with enough decimal digits
/// for `zoom_exp`.
#[wasm_bindgen]
pub fn rebase_anchor(
    anchor_str: &str,
    delta_m: f64,
    delta_exp: i32,
    zoom_exp: i32,
) -> Result<String, JsValue> {
    let zoom_fe = FloatExp::new(0.5, zoom_exp);
    let frac_limbs = frac_limbs_for_zoom(zoom_fe);
    let anchor =
        Fixed::from_decimal_str(anchor_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let delta = Fixed::from_f64_exp(delta_m, delta_exp, frac_limbs);
    let sum = anchor.add(&delta);

    // ~0.30103 decimal digits per bit + 16 guard digits.
    let neg_bits = (-zoom_exp).max(0) as f64;
    let dec_places = ((neg_bits * std::f64::consts::LOG10_2).ceil() as usize) + 16;
    Ok(sum.to_decimal_str(dec_places.max(20)))
}

fn pack_orbit_u32(orbit: &ReferenceOrbit) -> Vec<u32> {
    let mut out = Vec::with_capacity(orbit.points.len() * layout::COMPLEX_EXP_WORDS);
    for pt in &orbit.points {
        pt.to_layout().push_u32s(&mut out);
    }
    out
}

/// GPU-ready deep-zoom payload containing raw `u32` buffers matching `schema/MemoryLayout.json`.
#[wasm_bindgen]
pub struct DeepZoomPayload {
    primary_orbit: js_sys::Uint32Array,
    primary_bla: js_sys::Uint32Array,
    primary_bla_offsets: js_sys::Uint32Array,
    critical_orbit: js_sys::Uint32Array,
    critical_bla: js_sys::Uint32Array,
    critical_bla_offsets: js_sys::Uint32Array,
    primary_len: u32,
    critical_len: u32,
    escaped_iter: u32,
    escaped: bool,
    ref_offset_x_m: f32,
    ref_offset_x_exp: i32,
    ref_offset_y_m: f32,
    ref_offset_y_exp: i32,
    primary_cycle_start: u32,
    primary_cycle_period: u32,
    primary_trap_r_sq_m: f32,
    primary_trap_r_sq_exp: i32,
    primary_trap_dc_sq_m: f32,
    primary_trap_dc_sq_exp: i32,
    critical_cycle_start: u32,
    critical_cycle_period: u32,
    primary_cycle_bla_offset: u32,
    primary_cycle_bla_levels: u32,
    critical_cycle_bla_offset: u32,
    critical_cycle_bla_levels: u32,
    bla_max_dc_m: f32,
    bla_max_dc_exp: i32,
}

#[wasm_bindgen]
impl DeepZoomPayload {
    #[wasm_bindgen(getter)]
    pub fn primary_orbit(&self) -> js_sys::Uint32Array {
        self.primary_orbit.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn primary_bla(&self) -> js_sys::Uint32Array {
        self.primary_bla.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn primary_bla_offsets(&self) -> js_sys::Uint32Array {
        self.primary_bla_offsets.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn critical_orbit(&self) -> js_sys::Uint32Array {
        self.critical_orbit.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn critical_bla(&self) -> js_sys::Uint32Array {
        self.critical_bla.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn critical_bla_offsets(&self) -> js_sys::Uint32Array {
        self.critical_bla_offsets.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn primary_len(&self) -> u32 {
        self.primary_len
    }
    #[wasm_bindgen(getter)]
    pub fn critical_len(&self) -> u32 {
        self.critical_len
    }
    #[wasm_bindgen(getter)]
    pub fn escaped_iter(&self) -> u32 {
        self.escaped_iter
    }
    #[wasm_bindgen(getter)]
    pub fn escaped(&self) -> bool {
        self.escaped
    }
    #[wasm_bindgen(getter)]
    pub fn ref_offset_x_m(&self) -> f32 {
        self.ref_offset_x_m
    }
    #[wasm_bindgen(getter)]
    pub fn ref_offset_x_exp(&self) -> i32 {
        self.ref_offset_x_exp
    }
    #[wasm_bindgen(getter)]
    pub fn ref_offset_y_m(&self) -> f32 {
        self.ref_offset_y_m
    }
    #[wasm_bindgen(getter)]
    pub fn ref_offset_y_exp(&self) -> i32 {
        self.ref_offset_y_exp
    }
    #[wasm_bindgen(getter)]
    pub fn primary_cycle_start(&self) -> u32 {
        self.primary_cycle_start
    }
    #[wasm_bindgen(getter)]
    pub fn primary_cycle_period(&self) -> u32 {
        self.primary_cycle_period
    }
    #[wasm_bindgen(getter)]
    pub fn primary_trap_r_sq_m(&self) -> f32 {
        self.primary_trap_r_sq_m
    }
    #[wasm_bindgen(getter)]
    pub fn primary_trap_r_sq_exp(&self) -> i32 {
        self.primary_trap_r_sq_exp
    }
    #[wasm_bindgen(getter)]
    pub fn primary_trap_dc_sq_m(&self) -> f32 {
        self.primary_trap_dc_sq_m
    }
    #[wasm_bindgen(getter)]
    pub fn primary_trap_dc_sq_exp(&self) -> i32 {
        self.primary_trap_dc_sq_exp
    }
    #[wasm_bindgen(getter)]
    pub fn critical_cycle_start(&self) -> u32 {
        self.critical_cycle_start
    }
    #[wasm_bindgen(getter)]
    pub fn critical_cycle_period(&self) -> u32 {
        self.critical_cycle_period
    }
    #[wasm_bindgen(getter)]
    pub fn primary_cycle_bla_offset(&self) -> u32 {
        self.primary_cycle_bla_offset
    }
    #[wasm_bindgen(getter)]
    pub fn primary_cycle_bla_levels(&self) -> u32 {
        self.primary_cycle_bla_levels
    }
    #[wasm_bindgen(getter)]
    pub fn critical_cycle_bla_offset(&self) -> u32 {
        self.critical_cycle_bla_offset
    }
    #[wasm_bindgen(getter)]
    pub fn critical_cycle_bla_levels(&self) -> u32 {
        self.critical_cycle_bla_levels
    }
    #[wasm_bindgen(getter)]
    pub fn bla_max_dc_m(&self) -> f32 {
        self.bla_max_dc_m
    }
    #[wasm_bindgen(getter)]
    pub fn bla_max_dc_exp(&self) -> i32 {
        self.bla_max_dc_exp
    }
}

/// Compute single-reference orbit(s) and linear BLA table(s) for Mandelbrot or Julia deep zoom.
/// Automatically probes the viewport when the center escapes to pick a deeper/non-escaping reference.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn compute_deep_zoom_payload(
    cr_str: &str,
    ci_str: &str,
    zr_str: &str,
    zi_str: &str,
    zoom_m: f32,
    zoom_exp: i32,
    max_iter: u32,
    is_julia: bool,
    aspect: f32,
    is_expmap: bool,
) -> Result<DeepZoomPayload, JsValue> {
    let zoom = FloatExp::new(zoom_m, zoom_exp);
    let frac_limbs = frac_limbs_for_zoom(zoom);

    let cr = Fixed::from_decimal_str(cr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let ci = Fixed::from_decimal_str(ci_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let (zr, zi) = if is_julia {
        (
            Fixed::from_decimal_str(zr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?,
            Fixed::from_decimal_str(zi_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?,
        )
    } else {
        (Fixed::zero(frac_limbs), Fixed::zero(frac_limbs))
    };

    let selected = select_smart_reference(
        &zr, &zi, &cr, &ci, zoom, aspect, max_iter, is_julia, is_expmap,
    );

    let max_dc = if is_julia {
        FloatExp::ZERO
    } else if is_expmap {
        compute_max_dc_expmap(zoom, aspect)
    } else {
        compute_max_dc_for_offset(zoom, aspect, selected.ref_offset_x, selected.ref_offset_y)
    };

    let primary_bla = build_bla_table(&selected.primary, max_dc, is_julia, max_iter);
    let primary_trap = compute_interior_trap(
        &selected.primary.points,
        selected.primary.cycle_start,
        selected.primary.cycle_period,
        max_dc,
        is_julia,
    );
    let p_orb = pack_orbit_u32(&selected.primary);
    let p_bla = primary_bla.pack_nodes_u32();

    let (
        c_orb,
        c_bla,
        c_bla_offsets,
        critical_len,
        critical_cycle_start,
        critical_cycle_period,
        critical_cycle_bla_offset,
        critical_cycle_bla_levels,
    ) = if let Some(ref critical) = selected.critical {
        let critical_bla = build_bla_table(critical, FloatExp::ZERO, true, max_iter);
        let c_orb = pack_orbit_u32(critical);
        let c_bla = critical_bla.pack_nodes_u32();
        let len = critical.points.len() as u32;
        (
            c_orb,
            c_bla,
            critical_bla.level_offsets,
            len,
            critical.cycle_start,
            critical.cycle_period,
            critical_bla.cycle_bla_offset,
            critical_bla.cycle_bla_levels,
        )
    } else {
        (Vec::new(), Vec::new(), Vec::new(), 0, 0, 0, 0, 0)
    };

    Ok(DeepZoomPayload {
        primary_orbit: js_sys::Uint32Array::from(&p_orb[..]),
        primary_bla: js_sys::Uint32Array::from(&p_bla[..]),
        primary_bla_offsets: js_sys::Uint32Array::from(&primary_bla.level_offsets[..]),
        critical_orbit: js_sys::Uint32Array::from(&c_orb[..]),
        critical_bla: js_sys::Uint32Array::from(&c_bla[..]),
        critical_bla_offsets: js_sys::Uint32Array::from(&c_bla_offsets[..]),
        primary_len: selected.primary.points.len() as u32,
        critical_len,
        escaped_iter: selected.primary.escaped_iter,
        escaped: selected.primary.escaped,
        ref_offset_x_m: selected.ref_offset_x.m,
        ref_offset_x_exp: selected.ref_offset_x.exp,
        ref_offset_y_m: selected.ref_offset_y.m,
        ref_offset_y_exp: selected.ref_offset_y.exp,
        primary_cycle_start: selected.primary.cycle_start,
        primary_cycle_period: selected.primary.cycle_period,
        primary_trap_r_sq_m: primary_trap.r_sq.m,
        primary_trap_r_sq_exp: primary_trap.r_sq.exp,
        primary_trap_dc_sq_m: primary_trap.max_dc_sq.m,
        primary_trap_dc_sq_exp: primary_trap.max_dc_sq.exp,
        critical_cycle_start,
        critical_cycle_period,
        primary_cycle_bla_offset: primary_bla.cycle_bla_offset,
        primary_cycle_bla_levels: primary_bla.cycle_bla_levels,
        critical_cycle_bla_offset,
        critical_cycle_bla_levels,
        bla_max_dc_m: max_dc.m,
        bla_max_dc_exp: max_dc.exp,
    })
}

/// Layer 1 arbitrary-precision grid oracle exposed to WASM for headless Deno WebGPU differential tests.
/// Returns a flat `Float32Array` of `[iter, escaped (0|1), smooth_iter]` per pixel (stride 3).
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn evaluate_grid_oracle_wasm(
    center_zr: &str,
    center_zi: &str,
    center_cr: &str,
    center_ci: &str,
    zoom_m: f32,
    zoom_exp: i32,
    is_julia: bool,
    width: u32,
    height: u32,
    max_iter: u32,
) -> Result<js_sys::Float32Array, JsValue> {
    let zoom = FloatExp::new(zoom_m, zoom_exp);
    let results = evaluate_grid_oracle(
        center_zr,
        center_zi,
        center_cr,
        center_ci,
        zoom,
        is_julia,
        width as usize,
        height as usize,
        max_iter,
    )
    .map_err(|e| JsValue::from_str(&e))?;

    let mut flat = Vec::with_capacity(results.len() * 3);
    for r in results {
        flat.push(r.iter as f32);
        flat.push(if r.escaped { 1.0 } else { 0.0 });
        flat.push(r.smooth_iter);
    }
    Ok(js_sys::Float32Array::from(&flat[..]))
}

/// Result of a WASM minibrot nucleus search or refinement.
#[wasm_bindgen]
pub struct NucleusResult {
    cr: String,
    ci: String,
    period: u32,
    size_m: f32,
    size_exp: i32,
    converged: bool,
}

#[wasm_bindgen]
impl NucleusResult {
    #[wasm_bindgen(getter)]
    pub fn cr(&self) -> String {
        self.cr.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn ci(&self) -> String {
        self.ci.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn period(&self) -> u32 {
        self.period
    }
    #[wasm_bindgen(getter)]
    pub fn size_m(&self) -> f32 {
        self.size_m
    }
    #[wasm_bindgen(getter)]
    pub fn size_exp(&self) -> i32 {
        self.size_exp
    }
    #[wasm_bindgen(getter)]
    pub fn converged(&self) -> bool {
        self.converged
    }
}

fn decimal_places_for_zoom(zoom: FloatExp) -> usize {
    let neg_bits = zoom.exp.min(0).unsigned_abs() as f64;
    (((neg_bits * std::f64::consts::LOG10_2).ceil() as usize) + 16).max(20)
}

fn compute_search_radius(
    zoom: FloatExp,
    aspect: f32,
    search_radius_scale: Option<f32>,
) -> FloatExp {
    let safe_aspect = if aspect.is_finite() && aspect > 0.0 {
        aspect.max(1.0)
    } else {
        1.0
    };
    let safe_scale = match search_radius_scale {
        Some(s) if s.is_finite() && s > 0.0 => s,
        _ => 1.0,
    };
    zoom.mul(FloatExp::from_f32(safe_aspect))
        .mul(FloatExp::from_f32(safe_scale))
}

/// Locate the nearest Mandelbrot minibrot nucleus inside the current viewport using
/// ball-arithmetic period detection and arbitrary-precision `Fixed` + `ComplexExp64` Newton's method.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn find_minibrot_nucleus_wasm(
    cr_str: &str,
    ci_str: &str,
    zoom_m: f32,
    zoom_exp: i32,
    aspect: f32,
    max_iter: u32,
    search_radius_scale: Option<f32>,
) -> Result<NucleusResult, JsValue> {
    let zoom = FloatExp::new(zoom_m, zoom_exp);
    // Add one extra guard limb beyond standard orbit precision so deep Newton residuals vanish cleanly.
    let frac_limbs = frac_limbs_for_zoom(zoom) + 1;

    let cr = Fixed::from_decimal_str(cr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let ci = Fixed::from_decimal_str(ci_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;

    let search_radius = compute_search_radius(zoom, aspect, search_radius_scale);
    let res = find_minibrot_nucleus(&cr, &ci, search_radius, max_iter);
    if !res.converged {
        return Ok(NucleusResult {
            cr: cr_str.to_string(),
            ci: ci_str.to_string(),
            period: 0,
            size_m: 0.0,
            size_exp: 0,
            converged: false,
        });
    }

    let dec_places = decimal_places_for_zoom(zoom);
    Ok(NucleusResult {
        cr: res.cr.to_decimal_str(dec_places),
        ci: res.ci.to_decimal_str(dec_places),
        period: res.period,
        size_m: res.size.m,
        size_exp: res.size.exp,
        converged: true,
    })
}

/// Refine a known period-`period` minibrot nucleus to high precision for `target_zoom` before diving.
#[wasm_bindgen]
pub fn refine_minibrot_nucleus_wasm(
    cr_str: &str,
    ci_str: &str,
    period: u32,
    target_zoom_m: f32,
    target_zoom_exp: i32,
) -> Result<NucleusResult, JsValue> {
    let target_zoom = FloatExp::new(target_zoom_m, target_zoom_exp);
    let frac_limbs = frac_limbs_for_zoom(target_zoom) + 1;

    let cr = Fixed::from_decimal_str(cr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let ci = Fixed::from_decimal_str(ci_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;

    let res = refine_minibrot_nucleus(&cr, &ci, period);
    if !res.converged {
        return Ok(NucleusResult {
            cr: cr_str.to_string(),
            ci: ci_str.to_string(),
            period: 0,
            size_m: 0.0,
            size_exp: 0,
            converged: false,
        });
    }

    let dec_places = decimal_places_for_zoom(target_zoom);
    Ok(NucleusResult {
        cr: res.cr.to_decimal_str(dec_places),
        ci: res.ci.to_decimal_str(dec_places),
        period: res.period,
        size_m: res.size.m,
        size_exp: res.size.exp,
        converged: true,
    })
}

/// Result of a WASM Misiurewicz spiral-center search.
#[wasm_bindgen]
pub struct MisiurewiczResult {
    cr: String,
    ci: String,
    preperiod: u32,
    period: u32,
    converged: bool,
}

#[wasm_bindgen]
impl MisiurewiczResult {
    #[wasm_bindgen(getter)]
    pub fn cr(&self) -> String {
        self.cr.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn ci(&self) -> String {
        self.ci.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn preperiod(&self) -> u32 {
        self.preperiod
    }
    #[wasm_bindgen(getter)]
    pub fn period(&self) -> u32 {
        self.period
    }
    #[wasm_bindgen(getter)]
    pub fn converged(&self) -> bool {
        self.converged
    }
}

/// Locate the nearest Mandelbrot Misiurewicz spiral center (`z_{q+p}(c) = z_q(c)`, `q >= 2, p >= 1`)
/// inside the current viewport using two-stage ball-arithmetic detection and deflated Newton's method.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn find_misiurewicz_wasm(
    cr_str: &str,
    ci_str: &str,
    zoom_m: f32,
    zoom_exp: i32,
    aspect: f32,
    max_iter: u32,
    search_radius_scale: Option<f32>,
) -> Result<MisiurewiczResult, JsValue> {
    let zoom = FloatExp::new(zoom_m, zoom_exp);
    let frac_limbs = frac_limbs_for_zoom(zoom) + 1;

    let cr = Fixed::from_decimal_str(cr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let ci = Fixed::from_decimal_str(ci_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;

    let search_radius = compute_search_radius(zoom, aspect, search_radius_scale);
    let res = find_misiurewicz(&cr, &ci, search_radius, max_iter);
    if !res.converged {
        return Ok(MisiurewiczResult {
            cr: cr_str.to_string(),
            ci: ci_str.to_string(),
            preperiod: 0,
            period: 0,
            converged: false,
        });
    }

    let dec_places = decimal_places_for_zoom(zoom);
    Ok(MisiurewiczResult {
        cr: res.cr.to_decimal_str(dec_places),
        ci: res.ci.to_decimal_str(dec_places),
        preperiod: res.preperiod,
        period: res.period,
        converged: true,
    })
}
