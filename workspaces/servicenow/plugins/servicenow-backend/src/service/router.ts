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
import { InputError, NotAllowedError } from '@backstage/errors';
import { UserInfoService } from '@backstage/backend-plugin-api';
import { CatalogService } from '@backstage/plugin-catalog-node';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { validateIncidentQueryParams } from './validator';
import { HttpAuthService, LoggerService } from '@backstage/backend-plugin-api';
import express from 'express';
import Router from 'express-promise-router';
import { DefaultServiceNowClient } from '../service-now-rest/client';
import { ServiceNowConfig } from '../../config';
import { ServiceNowSchemaChecker } from '../service-now-rest/schema-checker';
import { ServiceNowConnection } from '../service-now-rest/connection';

export interface RouterOptions {
  logger: LoggerService;
  servicenowConfig: ServiceNowConfig;
  httpAuth: HttpAuthService;
  catalog: CatalogService;
  userInfo: UserInfoService;
}

export async function createRouter(
  options: RouterOptions,
): Promise<express.Router> {
  const { logger, servicenowConfig, httpAuth, catalog, userInfo } = options;

  logger.info(
    `Creating router for ServiceNow with instance URL: ${servicenowConfig.servicenow?.instanceUrl}`,
  );

  const conn = new ServiceNowConnection(
    servicenowConfig,
    logger.child({ service: 'servicenow-connection' }),
  );
  const client = new DefaultServiceNowClient(
    conn,
    logger.child({ service: 'servicenow-client' }),
  );
  const schemaChecker = new ServiceNowSchemaChecker(conn);
  const router = Router();
  router.use(express.json());

  router.get('/health', (_, response) => {
    logger.info('PONG!');
    response.json({ status: 'ok' });
  });

  router.get('/incidents', async (req, res) => {
    const credentials = await httpAuth.credentials(req, {
      allow: ['user'],
    });

    // Only display controls come from the request. Identity and ServiceNow
    // annotation values must come from the authenticated catalog context.
    const { entityRef, ...filters } = req.query;
    const allowedFilters = new Set([
      'state',
      'priority',
      'search',
      'limit',
      'offset',
      'order',
      'orderBy',
    ]);
    if (Object.keys(filters).some(key => !allowedFilters.has(key))) {
      throw new InputError('Unsupported incident query parameter.');
    }

    const userRef = credentials.principal.userEntityRef;
    let scope: Record<string, string>;
    if (entityRef !== undefined) {
      if (typeof entityRef !== 'string' || !entityRef.trim()) {
        throw new InputError('entityRef must be a non-empty string.');
      }
      const entity = await catalog.getEntityByRef(entityRef, { credentials });
      const { ownershipEntityRefs } = await userInfo.getUserInfo(credentials);
      if (
        !entity ||
        (stringifyEntityRef(entity) !== userRef &&
          !entity.relations?.some(
            relation =>
              relation.type === 'ownedBy' &&
              ownershipEntityRefs.includes(relation.targetRef),
          ))
      ) {
        throw new NotAllowedError(
          'Not authorized to view incidents for this entity.',
        );
      }
      const annotations = entity.metadata.annotations ?? {};
      const entityId = annotations['servicenow.com/entity-id'];
      if (!entityId) {
        throw new InputError('The catalog entity has no ServiceNow entity ID.');
      }
      scope = { entityId };
      for (const [name, value] of Object.entries(annotations)) {
        if (
          name.startsWith('servicenow.com/') &&
          name !== 'servicenow.com/entity-id'
        ) {
          const field = name.slice('servicenow.com/'.length);
          if (
            !/^[a-z][a-z0-9_]*$/.test(field) ||
            allowedFilters.has(field) ||
            [
              'entityId',
              'entityRef',
              'userEmail',
              'u_backstage_entity_id',
            ].includes(field)
          ) {
            throw new InputError(
              'Invalid ServiceNow catalog annotation field.',
            );
          }
          scope[field] = value;
        }
      }
    } else {
      const user = await catalog.getEntityByRef(userRef, { credentials });
      const email =
        user?.spec?.profile && (user.spec.profile as { email?: unknown }).email;
      if (typeof email !== 'string' || !email.trim()) {
        throw new NotAllowedError(
          'No email is configured for the current user.',
        );
      }
      scope = { userEmail: email };
    }
    const validatedParams = await validateIncidentQueryParams(
      { ...filters, ...scope },
      schemaChecker,
    );

    try {
      const incidents = await client.fetchIncidents(validatedParams);
      res.json(incidents);
    } catch (error) {
      if (error instanceof InputError) {
        throw error;
      }

      // Log the full error and throw a generic one
      logger.error('Failed to fetch incidents from ServiceNow', error);
      throw new Error('Failed to fetch incidents from ServiceNow');
    }
  });

  return router;
}
