import { describe, expect, it } from 'vitest';
import { cameraZoomLabel, pinchedCameraZoom, stepCameraZoom } from './camera-zoom';

describe('camera zoom', () => {
  it('zooms in when the fingers spread and out when they close, within the camera range', () => {
    expect(pinchedCameraZoom(0, 2)).toBe(0.5);
    expect(pinchedCameraZoom(0.5, 0.5)).toBe(0.25);
    expect(pinchedCameraZoom(0.8, 3)).toBe(1);
    expect(pinchedCameraZoom(0.1, 0.2)).toBe(0);
  });

  it('steps by a tenth with the buttons and stops at the ends', () => {
    expect(stepCameraZoom(0, 1)).toBe(0.1);
    expect(stepCameraZoom(0.3, -1)).toBe(0.2);
    expect(stepCameraZoom(0.95, 1)).toBe(1);
    expect(stepCameraZoom(0.05, -1)).toBe(0);
  });

  it('labels the zoom as a share of the camera range', () => {
    expect(cameraZoomLabel(0)).toBe('No zoom');
    expect(cameraZoomLabel(0.25)).toBe('Zoom 25%');
  });
});
