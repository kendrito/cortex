template <typename T>
T twice(T v) { return v + v; }

template <typename T>
struct Box {
  T value;
  T get() const { return value; }
  T doubled() const { return twice(get()); }
};

int use_box() {
  Box<int> b{3};
  return b.doubled() + twice(2);
}
