import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { ComptabiliteModule } from '../comptabilite/comptabilite.module';
import {
  CabinetAccessController,
  CabinetController,
} from './cabinet.controller';
import { CabinetService } from './cabinet.service';
import { PortefeuilleModule } from './portefeuille/portefeuille.module';
import { CollaborateursModule } from './collaborateurs/collaborateurs.module';
import { MissionsModule } from './missions/missions.module';
import { SupervisionModule } from './supervision/supervision.module';
import { ValidationSignatureModule } from './validation-signature/validation-signature.module';
import { HonorairesModule } from './honoraires/honoraires.module';
import { CommunicationModule } from './communication/communication.module';
import { DeontologieModule } from './deontologie/deontologie.module';
import { CabinetDashboardModule } from './dashboard/cabinet-dashboard.module';
import {
  CabinetSuiteController,
  PublicCabinetInviteController,
} from './suite/cabinet-suite.controller';
import { CabinetSuiteService } from './suite/cabinet-suite.service';
import { CabinetExpertEngineController } from './expert/cabinet-expert-engine.controller';
import { CabinetExpertEngineService } from './expert/cabinet-expert-engine.service';

@Module({
  imports: [
    DatabaseModule,
    ComptabiliteModule,
    JwtModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET') || 'jwt-secret',
        signOptions: { expiresIn: '2h' },
      }),
      inject: [ConfigService],
    }),
    PortefeuilleModule,
    CollaborateursModule,
    MissionsModule,
    SupervisionModule,
    ValidationSignatureModule,
    HonorairesModule,
    CommunicationModule,
    DeontologieModule,
    CabinetDashboardModule,
  ],
  controllers: [
    CabinetController,
    CabinetAccessController,
    CabinetSuiteController,
    PublicCabinetInviteController,
    CabinetExpertEngineController,
  ],
  providers: [CabinetService, CabinetSuiteService, CabinetExpertEngineService],
  exports: [
    CabinetService,
    PortefeuilleModule,
    CollaborateursModule,
    MissionsModule,
    SupervisionModule,
    ValidationSignatureModule,
    HonorairesModule,
    CommunicationModule,
    DeontologieModule,
    CabinetDashboardModule,
  ],
})
export class CabinetModule {}
