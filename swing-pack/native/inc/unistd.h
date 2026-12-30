#include <stddef.h>
typedef long ssize_t;
#define STDOUT_FILENO 1
#define STDERR_FILENO 2
ssize_t read(int, void *, size_t); ssize_t write(int, const void *, size_t); int pipe(int *); int dup2(int, int); int close(int); int chdir(const char *);
