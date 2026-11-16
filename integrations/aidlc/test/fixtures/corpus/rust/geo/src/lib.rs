//! A small geometry crate used as the Rust accuracy corpus of the campaign indexer.
//! Written for these tests; no third-party code.

pub mod shapes;
pub mod util;

use shapes::{Circle, Rect, Shape};
use util::clamp;

/// A point in the plane.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub fn new(x: f64, y: f64) -> Self {
        Point { x, y }
    }

    pub fn origin() -> Self {
        Self::new(0.0, 0.0)
    }

    pub fn distance(&self, other: &Point) -> f64 {
        let dx = self.x - other.x;
        let dy = self.y - other.y;
        (dx * dx + dy * dy).sqrt()
    }

    pub fn clamped(&self, lo: f64, hi: f64) -> Point {
        Point::new(clamp(self.x, lo, hi), clamp(self.y, lo, hi))
    }
}

macro_rules! square {
    ($v:expr) => {
        $v * $v
    };
}

/// Total area of a list of shapes (dynamic dispatch through the trait).
pub fn total_area(shapes: &[Box<dyn Shape>]) -> f64 {
    shapes.iter().map(|s| s.area()).sum()
}

/// The largest shape by area, if any.
pub fn largest(shapes: &[Box<dyn Shape>]) -> Option<usize> {
    let mut best: Option<(usize, f64)> = None;
    for (i, s) in shapes.iter().enumerate() {
        let a = s.area();
        if best.map_or(true, |(_, b)| a > b) {
            best = Some((i, a));
        }
    }
    best.map(|(i, _)| i)
}

pub fn unit_shapes() -> Vec<Box<dyn Shape>> {
    vec![
        Box::new(Circle::new(Point::origin(), 1.0)),
        Box::new(Rect::new(Point::origin(), Point::new(1.0, 1.0))),
    ]
}

pub fn squared_norm(p: &Point) -> f64 {
    square!(p.x) + square!(p.y)
}

/// Recursion: the n-th triangular number.
pub fn triangle(n: u32) -> u32 {
    if n == 0 {
        0
    } else {
        n + triangle(n - 1)
    }
}

pub mod math {
    pub fn lerp(a: f64, b: f64, t: f64) -> f64 {
        a + (b - a) * t
    }

    pub fn midpoint(a: f64, b: f64) -> f64 {
        lerp(a, b, 0.5)
    }
}

pub fn describe<T: Shape>(shape: &T) -> String {
    format!("{} with area {:.2}", shape.name(), shape.area())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distance_works() {
        let a = Point::new(0.0, 0.0);
        let b = Point::new(3.0, 4.0);
        assert_eq!(a.distance(&b), 5.0);
    }

    #[test]
    fn areas() {
        let shapes = unit_shapes();
        assert!(total_area(&shapes) > 4.0);
        assert_eq!(largest(&shapes), Some(0));
        assert_eq!(triangle(4), 10);
        assert_eq!(math::midpoint(2.0, 4.0), 3.0);
    }
}
