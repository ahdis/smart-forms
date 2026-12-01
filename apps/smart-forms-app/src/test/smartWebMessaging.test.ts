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

import type Client from 'fhirclient/lib/Client';
import {
  getEhrWindow,
  notifyEhrUiDone,
  readSmartWebMessagingContext,
  responseIsSmartWebMessageResponse,
  sendSmartWebMessage,
  smartWebMessageResponseIsSuccess
} from '../utils/smartWebMessaging.ts';
import type { SmartWebMessage, SmartWebMessagingContext } from '../utils/smartWebMessaging.ts';

const EHR_ORIGIN = 'https://ehr.example.org';

const messagingContext: SmartWebMessagingContext = {
  messagingHandle: 'handle-abc',
  ehrOrigin: EHR_ORIGIN
};

function mockClient(tokenResponse: Record<string, unknown> | undefined): Client {
  return { state: { tokenResponse } } as unknown as Client;
}

function mockEhrWindow() {
  return { postMessage: jest.fn() } as unknown as Window;
}

// The EHR answering a message the app has just posted
function dispatchEhrMessage(data: unknown, origin = EHR_ORIGIN) {
  window.dispatchEvent(new MessageEvent('message', { data: data, origin: origin }));
}

function lastPostedMessage(targetWindow: Window): SmartWebMessage {
  const postMessage = targetWindow.postMessage as jest.Mock;
  return postMessage.mock.calls[postMessage.mock.calls.length - 1][0] as SmartWebMessage;
}

describe('readSmartWebMessagingContext', () => {
  it('returns the handle and the origin when the EHR granted messaging', () => {
    const client = mockClient({
      access_token: 'mock-access-token',
      smart_web_messaging_handle: 'handle-abc',
      smart_web_messaging_origin: EHR_ORIGIN
    });

    expect(readSmartWebMessagingContext(client)).toEqual({
      messagingHandle: 'handle-abc',
      ehrOrigin: EHR_ORIGIN
    });
  });

  it('reduces an origin given as a full URL down to its origin', () => {
    const client = mockClient({
      smart_web_messaging_handle: 'handle-abc',
      smart_web_messaging_origin: 'https://ehr.example.org/patient/123?tab=documents'
    });

    expect(readSmartWebMessagingContext(client)?.ehrOrigin).toBe(EHR_ORIGIN);
  });

  it('returns null without a client or a token response', () => {
    expect(readSmartWebMessagingContext(null)).toBeNull();
    expect(readSmartWebMessagingContext(mockClient(undefined))).toBeNull();
  });

  it('returns null when either the handle or the origin is missing', () => {
    expect(
      readSmartWebMessagingContext(mockClient({ smart_web_messaging_handle: 'handle-abc' }))
    ).toBeNull();
    expect(
      readSmartWebMessagingContext(mockClient({ smart_web_messaging_origin: EHR_ORIGIN }))
    ).toBeNull();
    expect(
      readSmartWebMessagingContext(
        mockClient({ smart_web_messaging_handle: '', smart_web_messaging_origin: EHR_ORIGIN })
      )
    ).toBeNull();
  });

  it('returns null when the origin is not a URL', () => {
    expect(
      readSmartWebMessagingContext(
        mockClient({
          smart_web_messaging_handle: 'handle-abc',
          smart_web_messaging_origin: 'ehr.example.org'
        })
      )
    ).toBeNull();
  });
});

describe('getEhrWindow', () => {
  afterEach(() => {
    Object.defineProperty(window, 'opener', { value: null, writable: true, configurable: true });
  });

  it('returns null when the app was neither framed nor opened by the EHR', () => {
    expect(getEhrWindow()).toBeNull();
  });

  it('returns the window that opened the app', () => {
    const opener = mockEhrWindow();
    Object.defineProperty(window, 'opener', { value: opener, writable: true, configurable: true });

    expect(getEhrWindow()).toBe(opener);
  });
});

describe('responseIsSmartWebMessageResponse', () => {
  it('accepts a response carrying the id of the message it answers', () => {
    expect(
      responseIsSmartWebMessageResponse({ responseToMessageId: 'mocked-id-123', payload: {} })
    ).toBe(true);
  });

  it('rejects anything else', () => {
    expect(responseIsSmartWebMessageResponse(null)).toBe(false);
    expect(responseIsSmartWebMessageResponse('ui.done')).toBe(false);
    expect(responseIsSmartWebMessageResponse({ payload: {} })).toBe(false);
    expect(responseIsSmartWebMessageResponse({ responseToMessageId: '' })).toBe(false);
  });
});

describe('smartWebMessageResponseIsSuccess', () => {
  it('is true only for a success status', () => {
    expect(
      smartWebMessageResponseIsSuccess({
        responseToMessageId: 'mocked-id-123',
        payload: { status: 'success' }
      })
    ).toBe(true);
    expect(
      smartWebMessageResponseIsSuccess({
        responseToMessageId: 'mocked-id-123',
        payload: { status: 'failure' }
      })
    ).toBe(false);
    expect(
      smartWebMessageResponseIsSuccess({ responseToMessageId: 'mocked-id-123', payload: {} })
    ).toBe(false);
  });
});

describe('sendSmartWebMessage', () => {
  it('posts a message envelope to the EHR origin and resolves with its response', async () => {
    const targetWindow = mockEhrWindow();

    const responsePromise = sendSmartWebMessage(
      messagingContext,
      'ui.done',
      {},
      { targetWindow: targetWindow, timeoutMs: 1000 }
    );

    expect(targetWindow.postMessage).toHaveBeenCalledWith(
      {
        messagingHandle: 'handle-abc',
        messageId: 'mocked-id-123',
        messageType: 'ui.done',
        payload: {}
      },
      EHR_ORIGIN
    );

    const response = {
      messageId: 'ehr-message-id',
      responseToMessageId: 'mocked-id-123',
      payload: { status: 'success' }
    };
    dispatchEhrMessage(response);

    await expect(responsePromise).resolves.toEqual(response);
  });

  it('rejects when there is no EHR window to post to', async () => {
    await expect(
      sendSmartWebMessage(messagingContext, 'ui.done', {}, { targetWindow: null })
    ).rejects.toThrow('No EHR window');
  });

  it('ignores messages from another origin and messages answering something else', async () => {
    const targetWindow = mockEhrWindow();

    const responsePromise = sendSmartWebMessage(
      messagingContext,
      'ui.done',
      {},
      { targetWindow: targetWindow, timeoutMs: 1 }
    );

    dispatchEhrMessage(
      { responseToMessageId: 'mocked-id-123', payload: { status: 'success' } },
      'https://attacker.example.com'
    );
    dispatchEhrMessage({ responseToMessageId: 'another-message', payload: { status: 'success' } });
    dispatchEhrMessage('not a response');

    await expect(responsePromise).resolves.toBeNull();
  });

  it('waits for the final response when more are expected', async () => {
    const targetWindow = mockEhrWindow();

    const responsePromise = sendSmartWebMessage(
      messagingContext,
      'scratchpad.create',
      { resource: { resourceType: 'Patient' } },
      { targetWindow: targetWindow, timeoutMs: 1000 }
    );

    dispatchEhrMessage({
      responseToMessageId: 'mocked-id-123',
      additionalResponsesExpected: true,
      payload: { status: 'working' }
    });
    dispatchEhrMessage({
      responseToMessageId: 'mocked-id-123',
      payload: { status: 'success' }
    });

    await expect(responsePromise).resolves.toEqual({
      responseToMessageId: 'mocked-id-123',
      payload: { status: 'success' }
    });
  });
});

describe('notifyEhrUiDone', () => {
  let consoleWarnSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleWarnSpy.mockRestore();
  });

  it('posts a ui.done message once the EHR granted messaging', async () => {
    const targetWindow = mockEhrWindow();
    const client = mockClient({
      smart_web_messaging_handle: 'handle-abc',
      smart_web_messaging_origin: EHR_ORIGIN
    });

    const notifyPromise = notifyEhrUiDone(client, {
      targetWindow: targetWindow,
      timeoutMs: 1000
    });

    expect(lastPostedMessage(targetWindow)).toEqual({
      messagingHandle: 'handle-abc',
      messageId: 'mocked-id-123',
      messageType: 'ui.done',
      payload: {}
    });

    dispatchEhrMessage({ responseToMessageId: 'mocked-id-123', payload: { status: 'success' } });

    await expect(notifyPromise).resolves.toBeUndefined();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
  });

  it('does nothing when the EHR did not grant messaging', async () => {
    const targetWindow = mockEhrWindow();

    await notifyEhrUiDone(mockClient({ access_token: 'mock-access-token' }), {
      targetWindow: targetWindow
    });

    expect(targetWindow.postMessage).not.toHaveBeenCalled();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
  });

  it('warns and resolves when the EHR does not answer', async () => {
    const client = mockClient({
      smart_web_messaging_handle: 'handle-abc',
      smart_web_messaging_origin: EHR_ORIGIN
    });

    await expect(
      notifyEhrUiDone(client, { targetWindow: mockEhrWindow(), timeoutMs: 1 })
    ).resolves.toBeUndefined();

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'The EHR did not respond to the "ui.done" SMART web message'
    );
  });

  it('warns and resolves when the EHR rejects the message', async () => {
    const client = mockClient({
      smart_web_messaging_handle: 'handle-abc',
      smart_web_messaging_origin: EHR_ORIGIN
    });

    const notifyPromise = notifyEhrUiDone(client, {
      targetWindow: mockEhrWindow(),
      timeoutMs: 1000
    });

    dispatchEhrMessage({
      responseToMessageId: 'mocked-id-123',
      payload: { status: 'failure', statusDetail: { text: 'Message type is not supported' } }
    });

    await expect(notifyPromise).resolves.toBeUndefined();
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'The EHR rejected the "ui.done" SMART web message',
      { status: 'failure', statusDetail: { text: 'Message type is not supported' } }
    );
  });

  it('warns and resolves when there is no EHR window', async () => {
    const client = mockClient({
      smart_web_messaging_handle: 'handle-abc',
      smart_web_messaging_origin: EHR_ORIGIN
    });

    await expect(notifyEhrUiDone(client, { targetWindow: null })).resolves.toBeUndefined();

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Failed to send the "ui.done" SMART web message',
      expect.any(Error)
    );
  });
});
