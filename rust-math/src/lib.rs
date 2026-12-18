use wasm_bindgen::prelude::*;

pub mod bla;
pub mod fixed;
pub mod float_exp;
pub mod oracle;
pub mod orbit;

#[path = "generated/layout.rs"]
pub mod layout;

use crate::bla::build_bla_table;
use crate::fixed::{frac_limbs_for_zoom, Fixed};
use crate::float_exp::FloatExp;
use crate::oracle::evaluate_grid_oracle;
use crate::orbit::{compute_julia_orbits, compute_mandelbrot_orbit, ReferenceOrbit};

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
    let anchor = Fixed::from_decimal_str(anchor_str, frac_limbs)
        .map_err(|e| JsValue::from_str(&e))?;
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
}

/// Compute single-reference orbit(s) and linear BLA table(s) for Mandelbrot or Julia deep zoom.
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
) -> Result<DeepZoomPayload, JsValue> {
    let zoom = FloatExp::new(zoom_m, zoom_exp);
    let frac_limbs = frac_limbs_for_zoom(zoom);

    let cr = Fixed::from_decimal_str(cr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
    let ci = Fixed::from_decimal_str(ci_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;

    // Max |dc| across the viewport (diagonal half-width: sqrt(aspect^2 + 1) * zoom).
    let diag = (aspect * aspect + 1.0).sqrt().max(1.0);
    let max_dc = if is_julia {
        FloatExp::ZERO
    } else {
        zoom.mul(FloatExp::from_f32(diag))
    };

    if is_julia {
        let zr = Fixed::from_decimal_str(zr_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
        let zi = Fixed::from_decimal_str(zi_str, frac_limbs).map_err(|e| JsValue::from_str(&e))?;
        let (primary, critical) = compute_julia_orbits(&zr, &zi, &cr, &ci, max_iter);

        let primary_bla = build_bla_table(&primary.points, FloatExp::ZERO, true);
        let critical_bla = build_bla_table(&critical.points, FloatExp::ZERO, true);

        let p_orb = pack_orbit_u32(&primary);
        let p_bla = primary_bla.pack_nodes_u32();
        let c_orb = pack_orbit_u32(&critical);
        let c_bla = critical_bla.pack_nodes_u32();

        Ok(DeepZoomPayload {
            primary_orbit: js_sys::Uint32Array::from(&p_orb[..]),
            primary_bla: js_sys::Uint32Array::from(&p_bla[..]),
            primary_bla_offsets: js_sys::Uint32Array::from(&primary_bla.level_offsets[..]),
            critical_orbit: js_sys::Uint32Array::from(&c_orb[..]),
            critical_bla: js_sys::Uint32Array::from(&c_bla[..]),
            critical_bla_offsets: js_sys::Uint32Array::from(&critical_bla.level_offsets[..]),
            primary_len: primary.points.len() as u32,
            critical_len: critical.points.len() as u32,
            escaped_iter: primary.escaped_iter,
            escaped: primary.escaped,
        })
    } else {
        let primary = compute_mandelbrot_orbit(&cr, &ci, max_iter);
        let primary_bla = build_bla_table(&primary.points, max_dc, false);

        let p_orb = pack_orbit_u32(&primary);
        let p_bla = primary_bla.pack_nodes_u32();
        let empty: [u32; 0] = [];

        Ok(DeepZoomPayload {
            primary_orbit: js_sys::Uint32Array::from(&p_orb[..]),
            primary_bla: js_sys::Uint32Array::from(&p_bla[..]),
            primary_bla_offsets: js_sys::Uint32Array::from(&primary_bla.level_offsets[..]),
            critical_orbit: js_sys::Uint32Array::from(&empty[..]),
            critical_bla: js_sys::Uint32Array::from(&empty[..]),
            critical_bla_offsets: js_sys::Uint32Array::from(&empty[..]),
            primary_len: primary.points.len() as u32,
            critical_len: 0,
            escaped_iter: primary.escaped_iter,
            escaped: primary.escaped,
        })
    }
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
