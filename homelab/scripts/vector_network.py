# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "fire==0.7.1",
#   "pydantic==2.13.5",
# ]
# ///
from __future__ import annotations

from ipaddress import ip_address
import re
import socket

import fire  # type: ignore[import-untyped]
from pydantic import BaseModel, ConfigDict, Field, field_validator

HOSTNAME_PATTERN = re.compile(
    r"^(?=.{1,253}\.?$)"
    r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*"
    r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.?$"
)
MAC_ADDRESS_PATTERN = re.compile(r"^(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")


class PortProbe(BaseModel):
    model_config = ConfigDict(extra="forbid")

    host: str
    port: int = Field(ge=1, le=65535)
    timeout_seconds: float = Field(gt=0, le=30)

    @field_validator("host")
    @classmethod
    def host_is_valid(cls, value: str) -> str:
        try:
            return str(ip_address(value))
        except ValueError:
            if not HOSTNAME_PATTERN.fullmatch(value):
                raise ValueError("host must be an IP address or DNS hostname") from None
            return value.removesuffix(".").lower()


class WakeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mac_address: str

    @field_validator("mac_address")
    @classmethod
    def mac_address_is_valid(cls, value: str) -> str:
        if not MAC_ADDRESS_PATTERN.fullmatch(value):
            raise ValueError("mac_address must contain six colon-delimited octets")
        return value


def port_open(host: str, port: int, timeout_seconds: float = 2) -> None:
    probe = PortProbe(host=host, port=port, timeout_seconds=timeout_seconds)
    try:
        with socket.create_connection(
            (probe.host, probe.port),
            timeout=probe.timeout_seconds,
        ):
            return
    except OSError as error:
        raise SystemExit(1) from error


def send_magic_packet(mac_address: str) -> None:
    request = WakeRequest(mac_address=mac_address)
    mac_bytes = bytes.fromhex(request.mac_address.replace(":", ""))
    packet = b"\xff" * 6 + mac_bytes * 16
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as wake_socket:
        wake_socket.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for port in (7, 9):
            wake_socket.sendto(packet, ("255.255.255.255", port))


if __name__ == "__main__":
    fire.Fire(
        {
            "port-open": port_open,
            "send-magic-packet": send_magic_packet,
        }
    )
