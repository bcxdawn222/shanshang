export interface CameraPreferences extends MediaTrackConstraintSet {
  zoom?: number;
  focusMode?: 'manual' | 'continuous';
  focusDistance?: number;
}

const KEY = 'shanshang.camera-preferences.v1';

export function readCameraPreferences(): CameraPreferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (!value || typeof value !== 'object') return {};
    const result: CameraPreferences = {};
    if ('zoom' in value && typeof value.zoom === 'number' && Number.isFinite(value.zoom) && value.zoom > 0)
      result.zoom = value.zoom;
    if ('focusMode' in value && (value.focusMode === 'manual' || value.focusMode === 'continuous'))
      result.focusMode = value.focusMode;
    if (result.focusMode === 'manual' && 'focusDistance' in value && typeof value.focusDistance === 'number'
      && Number.isFinite(value.focusDistance) && value.focusDistance >= 0) result.focusDistance = value.focusDistance;
    return result;
  } catch (error) {
    console.warn('[camera] 无法读取硬件设置', error);
    return {};
  }
}

export function saveCameraPreferences(value: CameraPreferences) {
  localStorage.setItem(KEY, JSON.stringify(value));
}
