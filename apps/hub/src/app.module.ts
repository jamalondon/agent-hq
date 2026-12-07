import { join } from 'node:path';
import { type DynamicModule, Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import multer from 'multer';
import { AgentsService } from './agents/agents.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { BridgeGuard, OwnerGuard } from './auth/guards.js';
import { ChatService } from './chat/chat.service.js';
import { APP_CONFIG, type AppConfig } from './config.js';
import { BridgeFilesController, ChatController, FilesController, HealthController, HqController } from './controllers.js';
import { EventsService } from './events/events.service.js';
import { FilesService } from './files/files.service.js';
import { PrismaService } from './prisma.service.js';
import { BridgeConnection } from './realtime/bridge-connection.js';
import { OwnerBroadcaster } from './realtime/owner-broadcaster.js';
import { RealtimeGateway } from './realtime/realtime.gateway.js';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        MulterModule.register({
          // Stream straight to disk under FILES_DIR/tmp (never buffer 100 MB in memory).
          storage: multer.diskStorage({ destination: join(config.FILES_DIR, 'tmp') }),
          limits: { fileSize: config.MAX_UPLOAD_BYTES, files: 1, fields: 10, fieldSize: 8 * 1024 },
        }),
      ],
      controllers: [HealthController, AuthController, HqController, ChatController, FilesController, BridgeFilesController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        PrismaService,
        OwnerBroadcaster,
        BridgeConnection,
        EventsService,
        AgentsService,
        AuthService,
        ChatService,
        FilesService,
        OwnerGuard,
        BridgeGuard,
        RealtimeGateway,
      ],
    };
  }
}
