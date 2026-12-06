export const openApiDocument = {
  openapi: '3.0.3',
  info: { title: 'AIMS Inventory API', version: '1.0.0', description: 'Role-based inventory, fulfillment, and external order API.' },
  servers: [{ url: 'http://localhost:4000' }],
  tags: [{ name: 'Health' }, { name: 'Authentication' }, { name: 'Inventory' }, { name: 'Orders' }, { name: 'Integrations' }, { name: 'Audit' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      integrationKey: { type: 'apiKey', in: 'header', name: 'X-Integration-Key' }
    },
    schemas: {
      Item: { type: 'object', required: ['sku', 'name', 'category'], properties: { id: { type: 'string', format: 'uuid' }, sku: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' }, stockLevel: { type: 'integer', minimum: 0 }, reorderPoint: { type: 'integer', minimum: 0 }, reservedQuantity: { type: 'integer', minimum: 0 }, imageUrl: { type: 'string', nullable: true } } },
      ExternalOrder: { type: 'object', required: ['orderRef', 'targetSku', 'quantity'], properties: { orderRef: { type: 'string' }, clientName: { type: 'string' }, targetSku: { type: 'string' }, quantity: { type: 'integer', minimum: 1 }, priority: { type: 'string', enum: ['HIGH', 'NORMAL'] } } }
      ,AuditLog: { type: 'object', required: ['id', 'action', 'entityType', 'entityId', 'createdAt'], properties: { id: { type: 'string', format: 'uuid' }, action: { type: 'string' }, entityType: { type: 'string' }, entityId: { type: 'string' }, user: { type: 'object', nullable: true }, details: { type: 'object' }, createdAt: { type: 'string', format: 'date-time' } } }
    }
  },
  paths: {
    '/api/health': { get: { tags: ['Health'], summary: 'Liveness check', responses: { '200': { description: 'API process is running' } } } },
    '/api/health/ready': { get: { tags: ['Health'], summary: 'Readiness and database check', responses: { '200': { description: 'Ready' }, '503': { description: 'Database unavailable' } } } },
    '/api/auth/login': { post: { tags: ['Authentication'], summary: 'Login and receive JWT', responses: { '200': { description: 'Authenticated' }, '401': { description: 'Invalid credentials' } } } },
    '/api/items': { get: { tags: ['Inventory'], security: [{ bearerAuth: [] }], summary: 'Search, filter, sort, and paginate items', responses: { '200': { description: 'Paginated inventory' }, '401': { description: 'Unauthorized' } } }, post: { tags: ['Inventory'], security: [{ bearerAuth: [] }], summary: 'Create item', responses: { '201': { description: 'Created' }, '403': { description: 'Forbidden' } } } },
    '/api/items/export.csv': { get: { tags: ['Inventory'], security: [{ bearerAuth: [] }], summary: 'Export filtered inventory as CSV', responses: { '200': { description: 'CSV download' } } } },
    '/api/integrations/orders': { post: { tags: ['Integrations'], security: [{ integrationKey: [] }], summary: 'Submit an external order idempotently', parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }], responses: { '201': { description: 'Order queued' }, '200': { description: 'Idempotent replay' }, '401': { description: 'Invalid integration key' }, '409': { description: 'Duplicate order reference' } } } },
    '/api/orders/{id}/approve': { post: { tags: ['Orders'], security: [{ bearerAuth: [] }], summary: 'Admin approval', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Approved' }, '403': { description: 'Forbidden' } } } }
    ,'/api/audit-logs': { get: { tags: ['Audit'], security: [{ bearerAuth: [] }], summary: 'List append-only application audit events', responses: { '200': { description: 'Audit events' }, '401': { description: 'Unauthorized' } } } }
  }
};
