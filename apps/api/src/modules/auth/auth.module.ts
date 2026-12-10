import { Global, Module } from '@nestjs/common';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtService } from './jwt.service';
import { PasswordService } from './password.service';

@Global()
@Module({
  imports: [OrganizationsModule],
  controllers: [AuthController],
  providers: [AuthService, JwtService, PasswordService],
  exports: [JwtService, PasswordService],
})
export class AuthModule {}
