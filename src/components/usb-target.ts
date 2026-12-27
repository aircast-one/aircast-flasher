import type { BlockDevice, Board } from "@/types";

export const isUsbTarget = (path: string): boolean => path.startsWith("usb:");

export const usbFamily = (board: Board | null): string | null =>
  board === null
    ? null
    : /RK356/.test(board.detail)
      ? "rk356x"
      : /RK358/.test(board.detail)
        ? "rk3588"
        : /MSM8916/.test(board.detail)
          ? "fastboot"
          : null;

export const onlyOverUsb = (board: Board | null): boolean =>
  usbFamily(board) === "fastboot";

export const fitsBoard = (device: BlockDevice, board: Board | null): boolean =>
  isUsbTarget(device.path)
    ? board === null || device.path === `usb:${usbFamily(board)}`
    : !onlyOverUsb(board);

export const flashingModeSteps = (board: Board): string[] =>
  onlyOverUsb(board)
    ? [
        `Unplug the ${board.name} from this computer.`,
        "Hold the button next to its SIM slot.",
        "While holding it, plug the stick into this computer, then let go after 5 seconds.",
      ]
    : [
        `Unplug the ${board.name} from this computer.`,
        "Hold its BOOT button (some boards label it MASKROM or RECOVERY).",
        "While holding it, plug the board's USB OTG port (USB-C on most boards) into this computer, then let go after 2 seconds.",
      ];

export const connectHint = (board: Board | null): string =>
  onlyOverUsb(board)
    ? `Connect the ${board?.name} in flashing mode`
    : usbFamily(board) !== null
      ? "Insert an SD card or connect the board in flashing mode"
      : "Insert an SD card";
