import Config from 'react-native-config';

export const API_URL = Config.API_URL;
export const CCTV_USER = Config.CCTV_USER;
export const CCTV_PASSWORD = Config.CCTV_PASSWORD;

// Cloud backend URLs - populated in Phase 2 once the cloud server is deployed.
// Leave empty to keep using the local LAN API_URL during Phase 1.
export const CLOUD_API_URL = Config.CLOUD_API_URL || '';
export const CLOUD_WS_URL = Config.CLOUD_WS_URL || '';