import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { ComptabiliteModule } from '../comptabilite/comptabilite.module';
import { AchatsController } from './achats.controller';
import { AchatsService } from './achats.service';

@Module({
  imports: [DatabaseModule, ComptabiliteModule],
  controllers: [AchatsController],
  providers: [AchatsService],
  exports: [AchatsService],
})
export class AchatsModule {}
