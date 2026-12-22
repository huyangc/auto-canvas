"""Private, per-user credential store. Keys never go through argv or repo files."""

from __future__ import annotations

import ctypes as ct
from ctypes import wintypes as wt
import getpass
import os
import re
import sys

TARGET = "Netlist2Schematic/RSI/visual-readers"
GENERIC = 1


class _Credential(ct.Structure):
    _fields_ = [
        ("Flags", wt.DWORD),
        ("Type", wt.DWORD),
        ("TargetName", wt.LPWSTR),
        ("Comment", wt.LPWSTR),
        ("LastWritten", wt.FILETIME),
        ("CredentialBlobSize", wt.DWORD),
        ("CredentialBlob", ct.c_void_p),
        ("Persist", wt.DWORD),
        ("AttributeCount", wt.DWORD),
        ("Attributes", ct.c_void_p),
        ("TargetAlias", wt.LPWSTR),
        ("UserName", wt.LPWSTR),
    ]


def _manager():
    if sys.platform != "win32":
        raise ValueError("Use the private N2S_RSI_OPENAI_API_KEY environment variable on this OS.")
    lib = ct.WinDLL("Advapi32.dll", use_last_error=True)
    lib.CredReadW.argtypes = [wt.LPCWSTR, wt.DWORD, wt.DWORD, ct.POINTER(ct.POINTER(_Credential))]
    lib.CredReadW.restype = wt.BOOL
    lib.CredFree.argtypes = [ct.c_void_p]
    lib.CredFree.restype = None
    lib.CredWriteW.argtypes = [ct.POINTER(_Credential), wt.DWORD]
    lib.CredWriteW.restype = wt.BOOL
    return lib


def _load():
    lib = _manager()
    ptr = ct.POINTER(_Credential)()
    if not lib.CredReadW(TARGET, GENERIC, 0, ct.byref(ptr)):
        if ct.get_last_error() == 1168:
            return None
        raise ValueError("Credential vault unavailable")
    try:
        record = ptr.contents
        return ct.string_at(record.CredentialBlob, record.CredentialBlobSize).decode("utf-16-le")
    finally:
        lib.CredFree(ptr)


def _validate(value):
    if not value or not re.fullmatch(r"sk-[A-Za-z0-9_-]{24,800}", value):
        raise ValueError("Missing or invalid API credential. Use the interactive credential command.")
    return value


def key():
    if sys.platform == "win32":
        return _validate(_load())
    return _validate(os.getenv("N2S_RSI_OPENAI_API_KEY"))


def configure():
    lib = _manager()
    if not sys.stdin.isatty():
        raise ValueError("A private terminal is required")
    value = _validate(getpass.getpass("OpenAI key (hidden): ").strip())
    blob = ct.create_unicode_buffer(value)
    try:
        record = _Credential(
            Type=GENERIC,
            TargetName=TARGET,
            CredentialBlobSize=len(value) * 2,
            CredentialBlob=ct.addressof(blob),
            Persist=2,
            UserName="rsi-readers",
        )
        if not lib.CredWriteW(ct.byref(record), 0):
            raise ValueError("Could not write to Windows Credential Manager")
        if _load() != value:
            raise ValueError("Could not re-open the saved credential")
    finally:
        ct.memset(ct.addressof(blob), 0, ct.sizeof(blob))
    return {"configured": True, "store": "Windows Credential Manager", "target": TARGET}


def status():
    store = "Windows Credential Manager" if sys.platform == "win32" else "environment"
    try:
        key()
        return dict(configured=True, store=store)
    except ValueError:
        return dict(configured=False, store=store)


if __name__ == "__main__":
    print(configure() if sys.argv[1:] == ["set"] else status())
