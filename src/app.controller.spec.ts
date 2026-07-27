import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('returns the greeting', () => {
      expect(appController.getHello()).toBe('Hello, wellcome to OfficeSync!');
    });
  });

  describe('healthz', () => {
    it('reports ok', () => {
      expect(appController.checkHealth()).toMatchObject({ status: 'ok', service: 'health-check' });
    });
  });
});
