#pragma once

namespace geo {

struct Shape {
  double w, h;
  double area() const;
  double scaled(double k) const;
};

double total(const Shape *shapes, int n);
double unused_helper(int x);

}  // namespace geo
