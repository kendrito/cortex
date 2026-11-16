"""Executors — the only place in the kit that knows about a provider.

    base.py     the contract every executor implements
    fake.py     deterministic, scripted; drives tests and evaluations
    command.py  a local process, argv-only, with deadlines and no shell

Everything above this package reasons about capabilities. Nothing below it
leaks upward, which is what keeps the core provider-neutral.

Design: docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §7
"""

from __future__ import annotations

from aidlc.cli.executors.base import (
    CapabilityError,
    Degradation,
    Executor,
    ExecutorCapabilities,
    ExecutorError,
    InvocationRequest,
    InvocationResult,
    Usage,
    negotiate,
)
from aidlc.cli.executors.command import CommandExecutor
from aidlc.cli.executors.fake import FakeExecutor, Script

__all__ = [
    "CapabilityError",
    "CommandExecutor",
    "Degradation",
    "Executor",
    "ExecutorCapabilities",
    "ExecutorError",
    "FakeExecutor",
    "InvocationRequest",
    "InvocationResult",
    "Script",
    "Usage",
    "negotiate",
]
