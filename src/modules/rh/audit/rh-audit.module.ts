import { Module, Global } from '@nestjs/common';
import { RhAuditController } from './rh-audit.controller';
import { RhAuditService } from './rh-audit.service';
import { DatabaseModule } from '../../../infrastructure/database/database.module';

@Global()
@Module({
  imports: [DatabaseModule],
  controllers: [RhAuditController],
  providers: [RhAuditService],
  exports: [RhAuditService],
})
export class RhAuditModule {}
