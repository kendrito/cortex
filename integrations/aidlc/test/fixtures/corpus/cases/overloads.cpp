#include <string>

namespace ov {

int area(int side) { return side * side; }
double area(double w, double h) { return w * h; }
double area(const std::string &name) { return name.size(); }

struct Shape {
  virtual ~Shape() {}
  virtual double size() const { return 0; }
};

struct Square : Shape {
  double s;
  double size() const override { return area(s, s); }
};

double run(const Shape *shape) {
  int a = area(3);
  double b = area(2.0, 4.0);
  double c = area(std::string("x"));
  return a + b + c + shape->size();
}

}  // namespace ov
