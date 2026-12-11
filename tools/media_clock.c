// A clock that can be moved, for the README's story (tools/media_story.py): loaded into the popover's
// harness with DYLD_INSERT_LIBRARIES, it adds the number of seconds in the file $MEDIA_CLOCK (one
// little-endian double) to the time of day. That is how the story skips 47 minutes while the app,
// the bridge and the phone all still agree on what time it is. Only the time of day moves: timers
// and animations run on the machine's own clock.
//   clang -dynamiclib -O2 -o media_clock.dylib tools/media_clock.c
#include <fcntl.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static const volatile double *shift_at;

__attribute__((constructor)) static void open_shift(void) {
  const char *path = getenv("MEDIA_CLOCK");
  int fd = path ? open(path, O_RDONLY) : -1;
  if (fd < 0) return;
  void *p = mmap(0, sizeof(double), PROT_READ, MAP_SHARED, fd, 0);
  if (p != MAP_FAILED) shift_at = p;
  close(fd);
}

static long long shift_ns(void) { return shift_at ? (long long)(*shift_at * 1e9) : 0; }

static int my_gettimeofday(struct timeval *tv, void *tz) {
  int r = gettimeofday(tv, tz);
  if (tv) {
    long long us = tv->tv_sec * 1000000LL + tv->tv_usec + shift_ns() / 1000;
    tv->tv_sec = us / 1000000;
    tv->tv_usec = (int)(us % 1000000);
  }
  return r;
}

static int my_clock_gettime(clockid_t id, struct timespec *ts) {
  int r = clock_gettime(id, ts);
  if (id == CLOCK_REALTIME && ts) {
    long long ns = ts->tv_sec * 1000000000LL + ts->tv_nsec + shift_ns();
    ts->tv_sec = ns / 1000000000;
    ts->tv_nsec = ns % 1000000000;
  }
  return r;
}

static time_t my_time(time_t *t) {
  struct timespec ts;
  my_clock_gettime(CLOCK_REALTIME, &ts);
  if (t) *t = ts.tv_sec;
  return ts.tv_sec;
}

#define INTERPOSE(mine, theirs) \
  __attribute__((used, section("__DATA,__interpose"))) static const struct { const void *a, *b; } i_##theirs = { (const void *)mine, (const void *)theirs };
INTERPOSE(my_gettimeofday, gettimeofday)
INTERPOSE(my_clock_gettime, clock_gettime)
INTERPOSE(my_time, time)
