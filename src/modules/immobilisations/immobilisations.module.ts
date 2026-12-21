import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { ImmobilisationsController } from './immobilisations.controller';
import { ImmobilisationsService } from './immobilisations.service';

@Module({
  imports: [DatabaseModule],
  controllers: [ImmobilisationsController],
  providers: [ImmobilisationsService],
  exports: [ImmobilisationsService],
})
export class ImmobilisationsModule {}
