/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // --- API module boundaries (see apps/api/CLAUDE.md "Module boundaries") ---
    {
      name: 'api-providers-are-leaf',
      comment:
        'providers/ is the VM-provider abstraction; it must not depend on app layers (services, routes, jobs, middleware, repositories, lib).',
      severity: 'error',
      from: { path: '^apps/api/src/providers' },
      to: { path: '^apps/api/src/(services|routes|jobs|middleware|repositories|lib)' },
    },
    {
      name: 'api-repositories-are-data-access',
      comment:
        'repositories/ are Prisma data-access wrappers; they must not depend on business logic (services), HTTP (routes/jobs/middleware) or providers.',
      severity: 'error',
      from: { path: '^apps/api/src/repositories' },
      to: { path: '^apps/api/src/(services|routes|jobs|middleware|providers)' },
    },
    {
      name: 'api-services-no-routes',
      comment:
        'services/ contain business logic and must not import Express routers. JobLogger (jobs/log) is the only allowed jobs import.',
      severity: 'error',
      from: { path: '^apps/api/src/services' },
      to: { path: '^apps/api/src/(routes|middleware|jobs)', pathNot: '^apps/api/src/jobs/log' },
    },
    {
      name: 'api-routes-no-jobs',
      comment: 'routes/ must not enqueue or process jobs directly — go through services/.',
      severity: 'error',
      from: { path: '^apps/api/src/routes' },
      to: { path: '^apps/api/src/jobs' },
    },
    {
      name: 'api-lib-no-app-layers',
      comment:
        'lib/ is infrastructure (prisma, queue, config); it must not depend on app layers. middleware/requestLogger is allowed (request-context propagation).',
      severity: 'error',
      from: { path: '^apps/api/src/lib' },
      to: {
        path: '^apps/api/src/(services|routes|jobs|providers|repositories)',
      },
    },
    // --- Web module boundaries ---
    {
      name: 'web-components-no-pages',
      comment:
        'Shared components/hooks/lib must not import page components (page -> component is the allowed direction). Test files are exempt.',
      severity: 'error',
      from: {
        path: '^apps/web/src/(components|hooks|lib)',
        pathNot: '\\.test\\.tsx?$',
      },
      to: { path: '^apps/web/src/pages' },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    exclude: {
      // Generated Prisma client and build output are out of scope.
      path: '(^apps/api/src/generated|^apps/web/dist|dist/)',
    },
    tsPreCompilationDeps: true,
    // Only the web app uses tsconfig `paths` (@/*); the API resolves
    // relative imports, so a single tsConfig is enough.
    tsConfig: {
      fileName: 'apps/web/tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
