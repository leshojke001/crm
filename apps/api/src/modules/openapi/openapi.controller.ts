import { Controller, Get, Header } from '@nestjs/common';
import { ManualTransaction, Public } from '../../common/decorators';
import { OpenApiService } from './openapi.service';

@Controller()
@Public()
@ManualTransaction()
export class OpenApiController {
  constructor(private readonly openapi: OpenApiService) {}

  /** Machine-readable description of the API (OpenAPI 3.1), generated from the routes. */
  @Get('openapi.json')
  @Header('Cache-Control', 'no-cache')
  spec() { return this.openapi.document(); }
}
