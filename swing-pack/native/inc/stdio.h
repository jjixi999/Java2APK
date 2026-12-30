#include <stddef.h>
#include <stdarg.h>
typedef struct __sFILE FILE;
extern FILE *stdin, *stdout, *stderr;
#define _IOLBF 1
#define _IONBF 2
int snprintf(char *, size_t, const char *, ...);
int setvbuf(FILE *, char *, int, size_t);
