#include "shape.h"

int main() {
  geo::Shape s{2, 3};
  return static_cast<int>(geo::total(&s, 1) + s.scaled(2));
}
