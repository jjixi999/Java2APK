typedef void (*sighandler_t)(int);
typedef unsigned long sigset_t;
struct sigaction { int sa_flags; sighandler_t sa_handler; sigset_t sa_mask; void (*sa_restorer)(void); };
#define SIG_DFL ((sighandler_t)0)
#define SIG_IGN ((sighandler_t)1)
#define SIGHUP 1
#define SIGKILL 9
#define SIGSEGV 11
#define SIGSTOP 19
#define NSIG 65
int sigaction(int, const struct sigaction *, struct sigaction *);
