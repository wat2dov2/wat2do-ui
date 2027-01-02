import {
  getAccessToken,
  refreshAccessToken,
} from "@/shared/services/apiClient";
import { API_BASE_URL } from "@/shared/config/api";
import { readServerSentEvents } from "@/shared/services/serverSentEvents";
import type { components } from "@/shared/generated/api-types";

type UploadResponse = components["schemas"]["UploadResponse"];

/** What the form takes from an event's poster, and from a position's. */
export type EventPoster = components["schemas"]["EventFormDataResponse"];
export type PositionPoster = components["schemas"]["PositionImageResponse"];

interface UploadErrorResponse {
  detail?: string;
}

/** Hears a poster being sent and read. */
export interface PosterListener<Poster> {
  /** How much of the file has been sent, from 0 to 1; 1 once all of it has. */
  onSent: (sent: number) => void;
  /** Everything read so far, and whether that is everything the poster says. */
  onRead: (poster: Poster, complete: boolean) => void;
}

interface UploadRequest {
  method: "POST";
  headers: Record<string, string>;
  body: FormData;
}

function createUploadRequest(
  file: File,
  authentication: "session" | "none",
): UploadRequest {
  const form = new FormData();
  form.append("file", file);

  const headers: Record<string, string> = {};
  if (authentication === "session") {
    const token = getAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  return {
    method: "POST",
    headers,
    body: form,
  };
}

/**
 * `fetch` for an upload that also says how much of it has been sent, which
 * fetch cannot. Like fetch it answers as soon as the server does, and the body
 * comes in as it is sent.
 */
function fetchWithProgress(
  url: string,
  { method, headers, body }: UploadRequest,
  onSent: (sent: number) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = ({ lengthComputable, loaded, total }) => {
      if (lengthComputable && loaded < total) onSent(loaded / total);
    };
    request.upload.onload = () => onSent(1);

    const encoder = new TextEncoder();
    let taken = 0;
    let answer: ReadableStreamDefaultController<Uint8Array> | undefined;
    const pass = () => {
      const text = request.responseText.slice(taken);
      taken += text.length;
      if (text) answer?.enqueue(encoder.encode(text));
    };
    request.onreadystatechange = () => {
      if (request.readyState !== XMLHttpRequest.HEADERS_RECEIVED) return;
      const stream = new ReadableStream<Uint8Array>({ start: (controller) => { answer = controller; } });
      resolve(new Response(stream, { status: request.status }));
    };
    request.onprogress = pass;
    request.onload = () => {
      pass();
      answer?.close();
    };
    request.onerror = () => {
      // What fetch throws when the server cannot be reached, or is lost on the way.
      const error = new TypeError("Failed to fetch");
      answer?.error(error);
      reject(error);
    };
    request.send(body);
  });
}

async function getUploadErrorMessage(
  response: Response,
  failureLabel: string,
): Promise<string> {
  const body: UploadErrorResponse = await response.json().catch((err) => {
    console.error("Failed to parse file upload error response:", err);
    return {};
  });
  return body.detail || `${failureLabel} failed (${response.status})`;
}

async function ensureAccepted(response: Response, failureLabel: string): Promise<void> {
  if (!response.ok) {
    throw new Error(await getUploadErrorMessage(response, failureLabel));
  }
}

async function uploadFile(endpoint: string, file: File): Promise<string> {
  const failureLabel = "Upload";
  const send = () => fetch(`${API_BASE_URL}${endpoint}`, createUploadRequest(file, "session"));
  let response = await send();

  if (response.status === 401) {
    const refreshOutcome = await refreshAccessToken();
    if (refreshOutcome === "refreshed") {
      response = await send();
      if (response.status === 401) {
        throw new Error(`${failureLabel} failed: session expired`);
      }
    } else if (refreshOutcome === "rejected") {
      throw new Error(`${failureLabel} failed: session expired`);
    } else {
      throw new Error(`${failureLabel} failed: session temporarily unavailable`);
    }
  }

  await ensureAccepted(response, failureLabel);
  const data: UploadResponse = await response.json();
  return data.url;
}

export async function uploadEventImageUnsigned(file: File): Promise<string> {
  return uploadFile("/uploads/event-image", file);
}

export async function uploadAvatar(file: File): Promise<string> {
  return uploadFile("/uploads/avatar", file);
}

export async function uploadQRAsset(file: File): Promise<string> {
  return uploadFile("/uploads/qr-asset", file);
}

export async function uploadClaimProof(file: File): Promise<string> {
  return uploadFile("/uploads/claim-proof", file);
}

type PosterEvent =
  | components["schemas"]["EventPosterEvent"]
  | components["schemas"]["PositionPosterEvent"];

/**
 * Has a poster read, and returns where it is stored: null when it could not
 * be, so that the form sends it itself. Throws when nothing was read.
 */
async function readPoster<Poster>(
  endpoint: string,
  file: File,
  school: string,
  { onSent, onRead }: PosterListener<Poster>,
): Promise<string | null> {
  const url = `${API_BASE_URL}${endpoint}?school=${encodeURIComponent(school)}`;
  const request = createUploadRequest(file, "none");
  request.headers.Accept = "text/event-stream";
  const response = await fetchWithProgress(url, request, onSent);
  await ensureAccepted(response, "AI parsing");
  let isRead = false;
  let stored: string | null = null;
  if (response.body) {
    await readServerSentEvents(response.body, (message) => {
      const event = message as PosterEvent;
      if (event.type === "stored") stored = event.url;
      else if (event.type !== "failed") {
        isRead = event.type === "read";
        onRead(event.form as Poster, isRead);
      }
    });
  }
  if (!isRead) throw new Error("Nothing could be read from the poster");
  return stored;
}

export function readEventPoster(file: File, school: string, listener: PosterListener<EventPoster>): Promise<string | null> {
  return readPoster("/ai/parse-event-image", file, school, listener);
}

export function readPositionPoster(file: File, school: string, listener: PosterListener<PositionPoster>): Promise<string | null> {
  return readPoster("/ai/parse-position-image", file, school, listener);
}
