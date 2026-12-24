"""Training and measuring of the bots of PokerLab."""

import os

# Recent versions of ONNX Runtime report their use to Microsoft unless this says no
# before they are imported. Nothing here may leave the machine.
os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
