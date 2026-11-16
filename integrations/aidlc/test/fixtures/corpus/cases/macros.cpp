#define CHECK(x) do { if (!(x)) return -1; } while (0)
#define SQUARE(x) ((x) * (x))
#define TEST_CASE(name) int name()
#define PREFIX_CODE

PREFIX_CODE

int risky(int v) {
  CHECK(v > 0);
  return SQUARE(v);
}

int plain(int v) {
  return SQUARE(v) + 1;
}

TEST_CASE(case_one) {
  return risky(2) + plain(3);
}
