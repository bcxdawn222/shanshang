import disableDevtool from 'disable-devtool';
import { initAntiDevtool } from '../../../packages/shared/src/antiDevtool.ts';

void initAntiDevtool(disableDevtool, {
  isProd: Boolean(import.meta.env?.PROD),
  apiBase: new URL('../api/', new URL(import.meta.env.BASE_URL, location.origin)).pathname,
  app: 'admin',
});
