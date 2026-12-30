import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AluminiumController } from './aluminium.controller.js';
import { AluminiumService } from './aluminium.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AluminiumController],
  providers: [AluminiumService],
})
export class AluminiumModule {}
