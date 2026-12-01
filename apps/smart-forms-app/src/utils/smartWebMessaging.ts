/*
 * Copyright 2025 Commonwealth Scientific and Industrial Research
 * Organisation (CSIRO) ABN 41 687 119 230.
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

/**
 * SMART Web Messaging (http://hl7.org/fhir/uv/smart-web-messaging/) lets a launched app talk to
 * the EHR that launched it, over window.postMessage().
 *
 * The EHR grants it by returning a messaging handle together with its own origin in the token
 * response. Without both, messaging was not granted for this launch and everything here is a
 * no-op: the origin is what keeps the message from reaching anything but the EHR, so it is never
 * guessed.
 */

import type Client from 'fhirclient/lib/Client';
import { nanoid } from 'nanoid';
import type { tokenResponseCustomised } from '../features/smartAppLaunch/utils/launch.ts';

// Launch context parameters that carry the grant, as named by the IG
export const SMART_WEB_MESSAGING_HANDLE_KEY = 'smart_web_messaging_handle';
export const SMART_WEB_MESSAGING_ORIGIN_KEY = 'smart_web_messaging_origin';

// How long to wait for a response message from the EHR before giving up on it
export const SMART_WEB_MESSAGE_RESPONSE_TIMEOUT_MS = 5000;

export interface SmartWebMessagingContext {
  messagingHandle: string;
  ehrOrigin: string;
}

export interface SmartWebMessage {
  messagingHandle: string;
  messageId: string;
  messageType: string;
  payload: Record<string, unknown>;
}

export interface SmartWebMessageResponse {
  messageId?: string;
  responseToMessageId: string;
  additionalResponsesExpected?: boolean;
  payload: {
    status?: string;
    statusDetail?: { text?: string };
    [key: string]: unknown;
  };
}

export interface SendSmartWebMessageOptions {
  // Defaults to the window that launched this app, see getEhrWindow()
  targetWindow?: Window | null;
  timeoutMs?: number;
}

/**
 * Reads the SMART Web Messaging grant out of the token response.
 * Returns null when the EHR did not grant messaging for this launch.
 */
export function readSmartWebMessagingContext(
  client: Client | null
): SmartWebMessagingContext | null {
  const tokenResponse = client?.state.tokenResponse as tokenResponseCustomised | undefined;
  if (!tokenResponse) {
    return null;
  }

  const messagingHandle = tokenResponse[SMART_WEB_MESSAGING_HANDLE_KEY];
  const ehrOrigin = normaliseOrigin(tokenResponse[SMART_WEB_MESSAGING_ORIGIN_KEY]);

  if (typeof messagingHandle !== 'string' || messagingHandle === '' || ehrOrigin === null) {
    return null;
  }

  return { messagingHandle, ehrOrigin };
}

/**
 * The window to post messages to: the EHR either frames the app, or opens it in a tab of its own.
 */
export function getEhrWindow(): Window | null {
  if (typeof window === 'undefined') {
    return null;
  }

  if (window.parent && window.parent !== window.self) {
    return window.parent;
  }

  return window.opener ?? null;
}

export function responseIsSmartWebMessageResponse(data: unknown): data is SmartWebMessageResponse {
  if (typeof data !== 'object' || data === null) {
    return false;
  }

  const response = data as Partial<SmartWebMessageResponse>;
  return typeof response.responseToMessageId === 'string' && response.responseToMessageId !== '';
}

export function smartWebMessageResponseIsSuccess(response: SmartWebMessageResponse): boolean {
  return response.payload?.status === 'success';
}

/**
 * Posts a SMART web message to the EHR and resolves with its response, or with null if the EHR
 * does not respond in time. Rejects if there is no EHR window to post to.
 */
export function sendSmartWebMessage(
  messagingContext: SmartWebMessagingContext,
  messageType: string,
  payload: Record<string, unknown> = {},
  options: SendSmartWebMessageOptions = {}
): Promise<SmartWebMessageResponse | null> {
  const targetWindow = options.targetWindow ?? getEhrWindow();
  if (!targetWindow) {
    return Promise.reject(
      new Error(
        'No EHR window to post SMART web messages to, this app was neither framed nor opened by the EHR'
      )
    );
  }

  const message: SmartWebMessage = {
    messagingHandle: messagingContext.messagingHandle,
    messageId: nanoid(),
    messageType: messageType,
    payload: payload
  };

  // Listen before posting, the EHR may answer straight away
  const responsePromise = waitForSmartWebMessageResponse(
    message.messageId,
    messagingContext.ehrOrigin,
    options.timeoutMs ?? SMART_WEB_MESSAGE_RESPONSE_TIMEOUT_MS
  );

  targetWindow.postMessage(message, messagingContext.ehrOrigin);

  return responsePromise;
}

/**
 * Tells the EHR that the app is done with its work, i.e. the response was saved and whatever was
 * extracted from it has been written back. Never throws and never rejects: an EHR that does not
 * support messaging must not break saving.
 */
export async function notifyEhrUiDone(
  client: Client | null,
  options: SendSmartWebMessageOptions = {}
): Promise<void> {
  const messagingContext = readSmartWebMessagingContext(client);
  if (!messagingContext) {
    return;
  }

  try {
    const response = await sendSmartWebMessage(messagingContext, 'ui.done', {}, options);

    if (response === null) {
      console.warn('The EHR did not respond to the "ui.done" SMART web message');
      return;
    }

    if (!smartWebMessageResponseIsSuccess(response)) {
      console.warn('The EHR rejected the "ui.done" SMART web message', response.payload);
    }
  } catch (error) {
    console.warn('Failed to send the "ui.done" SMART web message', error);
  }
}

function waitForSmartWebMessageResponse(
  messageId: string,
  ehrOrigin: string,
  timeoutMs: number
): Promise<SmartWebMessageResponse | null> {
  return new Promise<SmartWebMessageResponse | null>((resolve) => {
    // Both of these only ever run after timeoutId below has been assigned
    function cleanUp() {
      window.removeEventListener('message', handleMessage);
      clearTimeout(timeoutId);
    }

    function handleMessage(event: MessageEvent) {
      // Only the EHR we were told about gets to answer
      if (event.origin !== ehrOrigin) {
        return;
      }

      const response: unknown = event.data;
      if (
        !responseIsSmartWebMessageResponse(response) ||
        response.responseToMessageId !== messageId ||
        response.additionalResponsesExpected
      ) {
        return;
      }

      cleanUp();
      resolve(response);
    }

    window.addEventListener('message', handleMessage);

    const timeoutId = setTimeout(() => {
      cleanUp();
      resolve(null);
    }, timeoutMs);
  });
}

function normaliseOrigin(rawOrigin: unknown): string | null {
  if (typeof rawOrigin !== 'string' || rawOrigin.trim() === '') {
    return null;
  }

  try {
    const { origin } = new URL(rawOrigin.trim());
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}
