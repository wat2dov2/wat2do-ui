/** The API's search length limit (`MAX_SEARCH_QUERY_LENGTH`); a longer search is refused. */
export const API_SEARCH_MAX_LENGTH = 200;

/** Terms the API's ILIKE match reads exactly as typed (its sanitizing leaves them unchanged). */
export const PLAIN_API_TERM = /^[\p{L}\p{N}_'-]+(?: [\p{L}\p{N}_'-]+)*$/u;
