//! Small numeric helpers.

pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

pub fn mean(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    Some(sum(values) / values.len() as f64)
}

fn sum(values: &[f64]) -> f64 {
    let mut total = 0.0;
    for v in values {
        total += v;
    }
    total
}

pub fn normalize(values: &mut [f64]) {
    fn scale(v: f64, by: f64) -> f64 {
        v / by
    }
    let s = sum(values);
    if s != 0.0 {
        for v in values.iter_mut() {
            *v = scale(*v, s);
        }
    }
}
