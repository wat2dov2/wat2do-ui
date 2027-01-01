// Runs at CloudFront on every request for a page or the API (cloudfront.tf fills in the names).
var TRAINING_CRAWLERS = ${training_crawlers};

function handler(event) {
  var request = event.request;
  var agent = request.headers['user-agent'] ? request.headers['user-agent'].value.toLowerCase() : '';
  // robots.txt stays readable, since it is what tells them to stay out.
  if (request.uri !== '/robots.txt' && TRAINING_CRAWLERS.some(function (name) { return agent.includes(name); })) {
    return {
      statusCode: 403,
      statusDescription: 'Forbidden',
      headers: { 'content-type': { value: 'text/plain' }, 'cache-control': { value: 'no-store' } },
      body: { encoding: 'text', data: 'Wat2Do is closed to crawlers that train AI. See /robots.txt.' },
    };
  }
  request.headers['x-forwarded-host'] = { value: request.headers.host.value };
  request.headers['x-wat2do-viewer-ip'] = { value: event.viewer.ip };
  return request;
}
