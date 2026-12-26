// The in-app camera's zoom, as expo-camera takes it: 0 is no zoom and 1 is
// the most the camera can do. It is a share of the camera's range, not a
// magnification, so it is shown as a percentage.

const STEP = 0.1;
// How far a pinch moves the zoom: spreading the fingers to twice their
// distance adds half the camera's range.
const PINCH_SPEED = 0.5;

const clamp = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;

/** The zoom after a pinch that started at `start` has reached `scale`. */
export const pinchedCameraZoom = (start: number, scale: number) => clamp(start + (scale - 1) * PINCH_SPEED);

/** One press of − (direction -1) or + (direction 1). */
export const stepCameraZoom = (zoom: number, direction: 1 | -1) => clamp(zoom + direction * STEP);

export const cameraZoomLabel = (zoom: number) => (zoom <= 0 ? 'No zoom' : `Zoom ${Math.round(zoom * 100)}%`);
