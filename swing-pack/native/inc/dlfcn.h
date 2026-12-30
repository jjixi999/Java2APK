#define RTLD_NOW 2
#define RTLD_GLOBAL 0x100
void *dlopen(const char *, int); void *dlsym(void *, const char *); char *dlerror(void);
