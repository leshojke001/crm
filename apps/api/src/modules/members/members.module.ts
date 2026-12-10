import { Module } from '@nestjs/common';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { StructureModule } from '../structure/structure.module';

@Module({ imports: [StructureModule], controllers: [MembersController], providers: [MembersService] })
export class MembersModule {}
