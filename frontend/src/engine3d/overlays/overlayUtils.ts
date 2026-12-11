import * as THREE from "three";

export const OVERLAY_Y_BASE = 0.04;
export const OVERLAY_Y_UPPER = 0.043;
export const OVERLAY_PITCH_WIDTH = 68.0;
export const PENALTY_BOX_X_MIN = 36.0;
export const PENALTY_BOX_X_MAX = 52.5;
export const PENALTY_BOX_HALF_Z = 20.16;

interface CalloutSpec {
  title: string;
  subtitle?: string;
  accentColor: string;
}

/**
 * Render a sharp, high-contrast VAR broadcast callout sprite texture.
 * Caller is responsible for calling `texture.dispose()` on unmount/update.
 */
export function createCalloutBadgeTexture({
  title,
  subtitle,
  accentColor,
}: CalloutSpec): THREE.CanvasTexture {
  const width = 640;
  const height = 168;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, width, height);

    const padX = 16;
    const padY = 16;
    const boxW = width - padX * 2;
    const boxH = height - padY * 2;
    const radius = 16;

    // Rounded dark-glass container
    ctx.beginPath();
    ctx.moveTo(padX + radius, padY);
    ctx.lineTo(padX + boxW - radius, padY);
    ctx.quadraticCurveTo(padX + boxW, padY, padX + boxW, padY + radius);
    ctx.lineTo(padX + boxW, padY + boxH - radius);
    ctx.quadraticCurveTo(
      padX + boxW,
      padY + boxH,
      padX + boxW - radius,
      padY + boxH
    );
    ctx.lineTo(padX + radius, padY + boxH);
    ctx.quadraticCurveTo(padX, padY + boxH, padX, padY + boxH - radius);
    ctx.lineTo(padX, padY + radius);
    ctx.quadraticCurveTo(padX, padY, padX + radius, padY);
    ctx.closePath();

    ctx.fillStyle = "rgba(8, 10, 14, 0.94)";
    ctx.fill();

    ctx.lineWidth = 4;
    ctx.strokeStyle = accentColor;
    ctx.stroke();

    // Accent left indicator bar
    ctx.fillStyle = accentColor;
    ctx.fillRect(padX + 14, padY + 20, 6, boxH - 40);

    // Primary headline
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 30px Inter, system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(title, padX + 34, subtitle ? padY + 46 : padY + boxH / 2, boxW - 52);

    // Telemetry subtitle
    if (subtitle) {
      ctx.fillStyle = "#D4D4D8";
      ctx.font = "600 19px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(subtitle, padX + 34, padY + 92, boxW - 52);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
