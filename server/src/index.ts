import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrate, one, AppError } from './db.ts';
import './gl.ts';
import { api } from './routes.ts';
import { seed } from './seed.ts';
import { loadModules, mountModuleRoutes, seedModules } from './modules.ts';
import { registerRoutes } from './registers.ts';

migrate();
const mods = await loadModules();
if (!one('SELECT id FROM users LIMIT 1')) {
  console.log('Empty database: loading the Meghna Demo Steel Mills dataset…');
  seed();
  seedModules();
}
registerRoutes(api);
mountModuleRoutes(api);
console.log(`Modules loaded: ${mods.map((m) => m.id).join(', ') || 'none'}`);

const app = express();
app.use(express.json({ limit: '3mb' }));
app.use('/api', api);

// Local single-process mode also serves the built SPA. On Vercel the "web" service serves it instead.
const dist = import.meta.dirname ? resolve(import.meta.dirname, '../../web/dist') : '';
if (!process.env.VERCEL && dist && existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(resolve(dist, 'index.html')));
}

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof AppError ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Internal error: ' + err.message : err.message, code: err.code });
});

// Vercel imports the app; locally (npm start) it listens on a port.
if (!process.env.VERCEL) {
  const port = Number(process.env.PORT ?? 8080);
  app.listen(port, () => console.log(`IspatOne API listening on http://localhost:${port}`));
}

export default app;
