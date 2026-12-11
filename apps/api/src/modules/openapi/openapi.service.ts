import { Injectable, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { z, type ZodType } from 'zod';
import { IS_PUBLIC, NO_TENANT, PERMISSIONS_KEY } from '../../common/decorators';
import { ZodPipe } from '../../common/zod.pipe';

type Json = Record<string, unknown>;
interface RouteArg { index: number; data?: string; pipes?: unknown[] }

const PREFIX = '/api/v1';
const METHODS: Partial<Record<RequestMethod, string>> = {
  [RequestMethod.GET]: 'get', [RequestMethod.POST]: 'post', [RequestMethod.PUT]: 'put', [RequestMethod.PATCH]: 'patch', [RequestMethod.DELETE]: 'delete',
};

const join = (...parts: (string | undefined)[]) =>
  '/' + parts.flatMap((p) => (p ?? '').split('/')).filter(Boolean).join('/');
/** `:id` → `{id}`; the trailing wildcard of Nest has no OpenAPI form and is not used by our routes. */
const toOpenApiPath = (p: string) => p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
/** `createPayment` → `Create payment`: handler names are verbs, so they read as summaries. */
const humanize = (name: string) => { const w = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase(); return w[0]!.toUpperCase() + w.slice(1); };
const schemaOf = (pipes: unknown[] | undefined): ZodType | undefined =>
  pipes?.find((p): p is ZodPipe<unknown> => p instanceof ZodPipe)?.schema;
const jsonSchema = (s: ZodType): Json => {
  const { $schema: _, ...rest } = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Json;
  return rest;
};

/**
 * Builds the OpenAPI 3.1 description from the routes themselves: paths and methods from the Nest
 * metadata, request bodies, query and path parameters from the same zod schemas that validate them,
 * access from @Public / @RequirePermissions. So the document cannot drift away from the code.
 */
@Injectable()
export class OpenApiService {
  private cached?: Json;
  constructor(private readonly discovery: DiscoveryService, private readonly scanner: MetadataScanner, private readonly reflector: Reflector) {}

  document(): Json {
    return (this.cached ??= this.build());
  }

  private build(): Json {
    const paths: Record<string, Record<string, Json>> = {};
    const tags = new Set<string>();
    for (const wrapper of this.discovery.getControllers()) {
      const ctrl = wrapper.metatype as (new (...a: never[]) => object) | undefined;
      if (!ctrl || !wrapper.instance) continue;
      const base = Reflect.getMetadata(PATH_METADATA, ctrl) as string | string[] | undefined;
      const tag = ctrl.name.replace(/Controller$/, '');
      for (const name of this.scanner.getAllMethodNames(Object.getPrototypeOf(wrapper.instance))) {
        const handler = (ctrl.prototype as Record<string, unknown>)[name] as (...a: unknown[]) => unknown;
        const method = METHODS[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        if (!method || sub === undefined) continue;
        const path = toOpenApiPath(join(PREFIX, [base].flat()[0], [sub].flat()[0]));
        tags.add(tag);
        (paths[path] ??= {})[method] = this.operation(ctrl, handler, name, method, tag, path);
      }
    }
    return {
      openapi: '3.1.0',
      info: {
        title: 'andQ API', version: '1',
        description: 'REST API of andQ. Authenticate with `Authorization: Bearer <access token>` from `POST /api/v1/auth/login`; the token carries the selected organization. Errors have the shape `{ "error": { "code", "message", "details" } }`. Response bodies are described in docs/API.md.',
      },
      servers: [{ url: '/' }],
      tags: [...tags].sort().map((name) => ({ name })),
      components: {
        securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
        schemas: {
          Error: {
            type: 'object', required: ['error'],
            properties: { error: { type: 'object', required: ['code'], properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} } } },
          },
        },
      },
      security: [{ bearer: [] }],
      paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
    };
  }

  private operation(ctrl: object, handler: (...a: unknown[]) => unknown, name: string, method: string, tag: string, path: string): Json {
    const targets = [handler, ctrl] as (() => void)[];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const noTenant = this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets);
    const perms = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const args = Object.entries((Reflect.getMetadata(ROUTE_ARGS_METADATA, ctrl, name) ?? {}) as Record<string, RouteArg>);
    const parameters: Json[] = [];
    let body: Json | undefined;
    for (const [key, arg] of args) {
      const type = Number(key.split(':')[0]) as RouteParamtypes;
      const schema = schemaOf(arg.pipes);
      if (type === RouteParamtypes.BODY) {
        body = { required: true, content: { 'application/json': { schema: schema ? jsonSchema(schema) : {} } } };
      } else if (type === RouteParamtypes.PARAM && arg.data) {
        parameters.push({ name: arg.data, in: 'path', required: true, schema: schema ? jsonSchema(schema) : { type: 'string' } });
      } else if (type === RouteParamtypes.QUERY) {
        if (arg.data) parameters.push({ name: arg.data, in: 'query', schema: schema ? jsonSchema(schema) : { type: 'string' } });
        else if (schema) {
          const js = jsonSchema(schema) as { properties?: Record<string, Json>; required?: string[] };
          for (const [q, s] of Object.entries(js.properties ?? {})) {
            parameters.push({ name: q, in: 'query', required: js.required?.includes(q) && s.default === undefined, schema: s });
          }
        }
      }
    }
    // path parameters without a pipe still have to be declared
    for (const m of path.matchAll(/\{([^}]+)\}/g)) {
      if (!parameters.some((p) => p.in === 'path' && p.name === m[1])) parameters.push({ name: m[1], in: 'path', required: true, schema: { type: 'string' } });
    }
    const code = (Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ?? (method === 'post' ? 201 : 200);
    const access = isPublic ? 'Public.' : [noTenant ? 'Signed in, no organization needed.' : 'Signed in to an organization.', perms.length ? `Permissions: ${perms.map((p) => `\`${p}\``).join(', ')}.` : ''].join(' ').trim();
    const errorRef = { content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    return {
      tags: [tag], operationId: `${tag}_${name}`, summary: humanize(name), description: access,
      ...(isPublic && { security: [] }),
      ...(perms.length && { 'x-permissions': perms }),
      ...(parameters.length && { parameters }),
      ...(body && { requestBody: body }),
      responses: {
        [code]: { description: code === 204 ? 'No content' : 'OK' },
        ...(body || parameters.length ? { 400: { description: 'Validation failed (`validation_failed`) or another business rule', ...errorRef } } : {}),
        ...(!isPublic && { 401: { description: 'Not signed in', ...errorRef } }),
        ...(perms.length && { 403: { description: 'Missing permission', ...errorRef } }),
      },
    };
  }
}
