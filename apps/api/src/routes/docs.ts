import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import * as path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const spec = JSON.parse(readFileSync(path.join(__dirname, '../openapi.json'), 'utf8')) as Record<
  string,
  unknown
>;

export const docsRouter: Router = Router();

// Serve raw OpenAPI spec
docsRouter.get('/openapi.json', (_req, res) => {
  res.json(spec);
});

// Serve Swagger UI
const swaggerHtml = swaggerUi.generateHTML(spec, {
  customSiteTitle: 'Homelab Orchestrator API Docs',
});

docsRouter.use('/docs', swaggerUi.serveFiles(spec));
docsRouter.get('/docs', (_req, res) => {
  res.send(swaggerHtml);
});
