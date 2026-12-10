/*
 * Copyright 2025 The Backstage Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  BackstageCredentials,
  BackstageUserPrincipal,
  HttpAuthService,
} from '@backstage/backend-plugin-api';
import { AuthenticationError } from '@backstage/errors';
import express from 'express';
import request from 'supertest';

import { mockErrorHandler, mockServices } from '@backstage/backend-test-utils';
import { ServiceNowConfig } from '../../config';
import { createRouter } from './router';
import { CatalogService } from '@backstage/plugin-catalog-node';
import { UserInfoService } from '@backstage/backend-plugin-api';

const mockFetchIncidents = jest.fn();
const mockFieldExists = jest.fn();

jest.mock('../service-now-rest/client', () => {
  return {
    DefaultServiceNowClient: jest.fn().mockImplementation(() => ({
      fetchIncidents: mockFetchIncidents,
    })),
  };
});

jest.mock('../service-now-rest/schema-checker', () => {
  return {
    ServiceNowSchemaChecker: jest.fn().mockImplementation(() => ({
      fieldExists: mockFieldExists,
    })),
  };
});

describe('createRouter', () => {
  let app: express.Express;
  let mockHttpAuthService: jest.Mocked<HttpAuthService>;
  let mockServiceNowConfig: ServiceNowConfig;
  let mockCatalog: jest.Mocked<Pick<CatalogService, 'getEntityByRef'>>;

  beforeEach(async () => {
    jest.clearAllMocks();

    mockHttpAuthService = mockServices.httpAuth.mock();
    mockFieldExists.mockResolvedValue(true);

    mockServiceNowConfig = {
      servicenow: {
        instanceUrl: 'https://mock-instance.service-now.com',
        basicAuth: {
          username: 'testuser',
          password: 'testpassword',
        },
      },
    };

    mockCatalog = {
      getEntityByRef: jest.fn().mockImplementation(async (ref: string) => ({
        kind: 'User',
        metadata: {
          namespace: 'default',
          name: ref.split('/').pop(),
          annotations: { 'servicenow.com/entity-id': 'service-id-123' },
        },
        spec: { profile: { email: 'test.user@example.com' } },
      })),
    };
    const userInfo = {
      getUserInfo: jest.fn().mockResolvedValue({
        ownershipEntityRefs: ['user:default/test.user'],
      }),
    } as unknown as UserInfoService;
    const router = await createRouter({
      catalog: mockCatalog as unknown as CatalogService,
      userInfo,
      logger: mockServices.logger.mock(),
      servicenowConfig: mockServiceNowConfig,
      httpAuth: mockHttpAuthService,
    });

    app = express();
    app.use(router);
    app.use(mockErrorHandler());
  });

  describe('GET /health', () => {
    it('should return 200 with status ok', async () => {
      const response = await request(app).get('/health');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'ok' });
    });
  });

  describe('GET /incidents', () => {
    const mockAuthHeader = `Bearer mock-secret-token`;
    const mockCredentials: BackstageCredentials<BackstageUserPrincipal> = {
      $$type: '@backstage/BackstageCredentials',
      principal: { type: 'user', userEntityRef: 'user:default/test.user' },
    };
    const mockIncidentsData = [
      {
        sys_id: 'INC001',
        number: 'INC001',
        short_description: 'Test incident',
        description: 'Test incident description',
        sys_created_on: '2024-01-01',
        priority: 1,
        incident_state: 1,
        url: 'https://mock-instance.service-now.com/INC001',
      },
    ];

    it('should return 400 for an invalid limit query parameter', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);

      const response = await request(app)
        .get('/incidents?limit=abc')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(400);
      expect(response.body.error.name).toBe('InputError');
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should successfully retrieve incidents', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockFetchIncidents.mockResolvedValue({
        items: mockIncidentsData,
        totalCount: mockIncidentsData.length,
      });

      const response = await request(app)
        .get('/incidents?entityRef=user:default/test.user')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        items: expect.arrayContaining(
          mockIncidentsData.map(_incident =>
            expect.objectContaining({
              sys_id: expect.any(String),
              number: expect.any(String),
              short_description: expect.any(String),
              description: expect.any(String),
              sys_created_on: expect.any(String),
              priority: expect.any(Number),
              incident_state: expect.any(Number),
              url: expect.any(String),
            }),
          ),
        ),
        totalCount: mockIncidentsData.length,
      });
      expect(mockHttpAuthService.credentials).toHaveBeenCalledWith(
        expect.anything(),
        { allow: ['user'] },
      );
      expect(mockFetchIncidents).toHaveBeenCalledWith(
        expect.objectContaining({
          u_backstage_entity_id: 'service-id-123',
        }),
      );
    });

    it('should derive the current user email when no entityRef is provided', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockFetchIncidents.mockResolvedValue({
        items: [],
        totalCount: 0,
      });

      const response = await request(app)
        .get('/incidents')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        items: [],
        totalCount: 0,
      });
      expect(mockFetchIncidents).toHaveBeenCalledWith(
        expect.objectContaining({ userEmail: 'test.user@example.com' }),
      );
    });

    it('should allow incidents for an entity owned by the caller', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockCatalog.getEntityByRef.mockResolvedValueOnce({
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Component',
        metadata: {
          name: 'owned',
          namespace: 'default',
          annotations: {
            'servicenow.com/entity-id': 'service-sys-id',
            'servicenow.com/business_service': 'production',
          },
        },
        relations: [{ type: 'ownedBy', targetRef: 'user:default/test.user' }],
      });
      mockFetchIncidents.mockResolvedValue({ items: [], totalCount: 0 });

      const response = await request(app)
        .get('/incidents?entityRef=component:default/owned')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(200);
      expect(mockFetchIncidents).toHaveBeenCalledWith(
        expect.objectContaining({
          u_backstage_entity_id: 'service-sys-id',
          business_service: 'production',
        }),
      );
    });

    it('should reject an owned entity without a ServiceNow ID', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockCatalog.getEntityByRef.mockResolvedValueOnce({
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Component',
        metadata: { name: 'missing', namespace: 'default' },
        relations: [{ type: 'ownedBy', targetRef: 'user:default/test.user' }],
      });

      const response = await request(app)
        .get('/incidents?entityRef=component:default/missing')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(400);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should reject an entity the caller does not own', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockCatalog.getEntityByRef.mockResolvedValueOnce({
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Component',
        metadata: { name: 'private', namespace: 'default' },
      });

      const response = await request(app)
        .get('/incidents?entityRef=component:default/private')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(403);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should fail closed if the current user has no catalog email', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockCatalog.getEntityByRef.mockResolvedValueOnce(undefined);

      const response = await request(app)
        .get('/incidents')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(403);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should reject a caller-supplied ServiceNow entity ID', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);

      const response = await request(app)
        .get('/incidents?entityId=other-service')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(400);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should reject a caller-supplied email', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockFetchIncidents.mockResolvedValue({ items: [], totalCount: 0 });

      const response = await request(app)
        .get('/incidents?userEmail=ceo@example.com')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(400);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should return 401 if authorization is missing', async () => {
      mockHttpAuthService.credentials.mockRejectedValue(
        new AuthenticationError('Missing credentials'),
      );

      const response = await request(app).get(
        '/incidents?entityRef=user:default/test.user',
      );

      expect(response.status).toBe(401);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });

    it('should return 500 if fetching incidents fails', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockFetchIncidents.mockRejectedValue(new Error('ServiceNow is down'));

      const response = await request(app)
        .get('/incidents?entityRef=user:default/test.user')
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(500);
      expect(response.body.error.message).toBe(
        'Failed to fetch incidents from ServiceNow',
      );
    });

    it('should reject caller-provided ServiceNow annotation filters', async () => {
      mockHttpAuthService.credentials.mockResolvedValue(mockCredentials);
      mockFetchIncidents.mockResolvedValue({
        items: mockIncidentsData,
        totalCount: mockIncidentsData.length,
      });

      const response = await request(app)
        .get(
          '/incidents?entityRef=user:default/test.user&u_backstage_entity_id=other-service',
        )
        .set('Authorization', mockAuthHeader);

      expect(response.status).toBe(400);
      expect(mockFetchIncidents).not.toHaveBeenCalled();
    });
  });
});
