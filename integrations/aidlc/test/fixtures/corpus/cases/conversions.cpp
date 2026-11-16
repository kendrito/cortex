enum Color { Red, Green };
int f(int x) { return x; }
double f(double x) { return x; }
struct Meters {
  operator int() const { return 3; }
};
int g() { Color c = Red; return f(c); }
int h() { Meters m; return f(m); }
