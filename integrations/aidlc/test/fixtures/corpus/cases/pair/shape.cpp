#include "shape.h"

namespace geo {

double Shape::area() const { return w * h; }

double Shape::scaled(double k) const { return area() * k; }

double total(const Shape *shapes, int n) {
  double t = 0;
  for (int i = 0; i < n; i++) t += shapes[i].area();
  return t;
}

}  // namespace geo
