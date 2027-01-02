import importlib.util
import socket
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from pydantic import ValidationError

NETWORK_HELPER_PATH = (
    Path(__file__).resolve().parents[2] / "homelab" / "scripts" / "vector_network.py"
)
NETWORK_HELPER_SPEC = importlib.util.spec_from_file_location(
    "vector_network",
    NETWORK_HELPER_PATH,
)
if NETWORK_HELPER_SPEC is None or NETWORK_HELPER_SPEC.loader is None:
    raise RuntimeError("could not load the Vector network helper")
vector_network = importlib.util.module_from_spec(NETWORK_HELPER_SPEC)
sys.modules[NETWORK_HELPER_SPEC.name] = vector_network
NETWORK_HELPER_SPEC.loader.exec_module(vector_network)


class VectorNetworkTest(unittest.TestCase):
    def test_port_probe_validates_the_address_and_port(self) -> None:
        with self.assertRaises(ValidationError):
            vector_network.PortProbe(
                host="bad host!",
                port=70000,
                timeout_seconds=2,
            )

    @patch.object(vector_network.socket, "create_connection")
    def test_port_probe_uses_the_validated_timeout(
        self, create_connection: MagicMock
    ) -> None:
        create_connection.return_value.__enter__.return_value = None

        vector_network.port_open("192.0.2.10", 22, 3)

        create_connection.assert_called_once_with(("192.0.2.10", 22), timeout=3.0)

    @patch.object(vector_network.socket, "create_connection")
    def test_port_probe_accepts_a_tailnet_hostname(
        self, create_connection: MagicMock
    ) -> None:
        create_connection.return_value.__enter__.return_value = None

        vector_network.port_open(
            "Vector-Development.tailAA0e46.ts.net.",
            22,
            3,
        )

        create_connection.assert_called_once_with(
            ("vector-development.tailaa0e46.ts.net", 22),
            timeout=3.0,
        )

    @patch.object(vector_network.socket, "create_connection", side_effect=OSError)
    def test_closed_port_exits_unsuccessfully(self, _: MagicMock) -> None:
        with self.assertRaises(SystemExit) as result:
            vector_network.port_open("192.0.2.10", 22)

        self.assertEqual(1, result.exception.code)

    @patch.object(vector_network.socket, "socket")
    def test_magic_packet_is_broadcast_on_both_wol_ports(
        self,
        socket_factory: MagicMock,
    ) -> None:
        wake_socket = socket_factory.return_value.__enter__.return_value

        vector_network.send_magic_packet("00:11:22:33:44:55")

        wake_socket.setsockopt.assert_called_once_with(
            socket.SOL_SOCKET,
            socket.SO_BROADCAST,
            1,
        )
        packet = b"\xff" * 6 + bytes.fromhex("001122334455") * 16
        self.assertEqual(
            [
                (packet, ("255.255.255.255", 7)),
                (packet, ("255.255.255.255", 9)),
            ],
            [call.args for call in wake_socket.sendto.call_args_list],
        )


if __name__ == "__main__":
    unittest.main()
