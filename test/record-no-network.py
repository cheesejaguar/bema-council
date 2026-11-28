"""Run a local release check with Linux socket creation and connection denied."""
import ctypes
import errno
import os
import socket
import sys

lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
lib.seccomp_init.argtypes = [ctypes.c_uint32]
lib.seccomp_init.restype = ctypes.c_void_p
lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
lib.seccomp_load.argtypes = [ctypes.c_void_p]
lib.seccomp_release.argtypes = [ctypes.c_void_p]
ctx = lib.seccomp_init(0x7FFF0000)  # SCMP_ACT_ALLOW
if not ctx:
    raise RuntimeError("could not allocate the offline test filter")
try:
    for name in [b"socket", b"connect", b"socketcall", b"io_uring_setup"]:
        number = lib.seccomp_syscall_resolve_name(name)
        if number >= 0 and lib.seccomp_rule_add(ctx, 0x00050000 | errno.EPERM, number, 0):
            raise RuntimeError("could not install the offline test rule")
    if lib.seccomp_load(ctx):
        raise RuntimeError("kernel denied offline test setup")
finally:
    lib.seccomp_release(ctx)
try:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM):
        raise RuntimeError("offline test filter did not block sockets")
except PermissionError:
    pass
os.execvp(sys.argv[1], sys.argv[1:])
