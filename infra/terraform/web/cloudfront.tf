# wat2do.io, www and every school subdomain. Paths go to:
#   /media/*             a redirect to media.wat2do.io (Cloudflare R2), for links made
#                        before media moved there
#   /api/* (most)        the API on the Mac mini (api.wat2do.io); Caddy drops the /api prefix
#   /api/discovery, /api/revalidate-events, /api/render-instagram-slide
#                        Next's own routes on the server function
#   /_next/*, public/    the web bucket's _assets/
#   everything else      the server function

locals {
  public_root = "${path.module}/../../../frontend/public"
  # Each top-level entry of frontend/public: a file, or a folder as "<folder>/*".
  # A new top-level entry needs a terraform apply; deploy.sh refuses to deploy until then.
  public_patterns = sort(distinct([
    for file in fileset(local.public_root, "**") :
    length(split("/", file)) == 1 ? file : "${split("/", file)[0]}/*"
  ]))
  # What every page needs. A copy of the repository without frontend/public gives an empty
  # public_patterns without an error, and applying from one removed the rule of every static
  # picture (2027-01-01: 19 minutes of 404s), so the distribution refuses to plan without these.
  required_public_patterns = [
    "apple-touch-icon.png",
    "favicon.ico",
    "fonts/*",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "icons/*",
    "images/*",
    "manifest.json",
  ]
  missing_public_patterns = setsubtract(local.required_public_patterns, local.public_patterns)

  discovery_cache = jsondecode(file("${path.module}/../../../backend/controlbox/discovery_cache.json"))
  # A copy CloudFront may still answer with while it fetches a fresh one
  # (stale-while-revalidate) is held no longer than a policy's maximum TTL.
  cdn_max_ttl_seconds = local.discovery_cache.cdn_ttl_seconds + local.discovery_cache.cdn_stale_while_revalidate_seconds
  # The API's shared responses (backend/controlbox/api_cache.json, rust/src/api/cache_control.rs).
  api_cache           = jsondecode(file("${path.module}/../../../backend/controlbox/api_cache.json"))
  api_max_ttl_seconds = max([for policy in values(local.api_cache) : policy.shared_max_age_seconds + policy.stale_while_revalidate_seconds]...)
  next_routes         = ["/api/discovery", "/api/revalidate-events", "/api/render-instagram-slide"]

  image_delivery = jsondecode(file("${path.module}/../../../backend/controlbox/image_delivery.json"))

  ai_crawlers = jsondecode(file("${path.module}/../../../backend/controlbox/ai_crawlers.json"))
  viewer_request_code = templatefile("${path.module}/viewer_request.js", {
    training_crawlers = jsonencode([for name in local.ai_crawlers.training : lower(name)])
  })

  server_origin = "server"
  assets_origin = "assets"
  api_origin    = "api"
}

data "aws_cloudfront_cache_policy" "caching_disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_cache_policy" "caching_optimized" {
  name = "Managed-CachingOptimized"
}

# Forwards cookies, query strings and viewer headers, but not Host (a function
# URL and api.wat2do.io each need their own).
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

data "aws_cloudfront_origin_request_policy" "none" {
  name = "Managed-CORS-S3Origin"
}

# Each school is its own subdomain, and the website resolves it from
# X-Forwarded-Host. The API trusts X-Wat2Do-Viewer-Ip beside the origin secret
# (Caddy on the Mac). CloudFront overwrites both, whatever the visitor sent, and
# answers crawlers that train AI with a 403 before its cache is asked, so a
# refusal is never kept for anyone else.
resource "aws_cloudfront_function" "viewer" {
  name    = "wat2do-web-viewer"
  runtime = "cloudfront-js-2.0"
  comment = "Forward the viewer's host and address."
  publish = true
  code    = local.viewer_request_code
}

# The API serves at its root: /api/events on the site is /events on api.wat2do.io.
resource "aws_cloudfront_function" "api" {
  name    = "wat2do-web-api"
  runtime = "cloudfront-js-2.0"
  comment = "Forward the viewer's host and address."
  publish = true
  code    = local.viewer_request_code
}

# Media lives on Cloudflare R2 at media.wat2do.io (r2.tf), where bandwidth is
# free. Links from before the move (wat2do.io/media/<bucket>/<file>) redirect.
resource "aws_cloudfront_function" "media_redirect" {
  name    = "wat2do-web-media-redirect"
  runtime = "cloudfront-js-2.0"
  comment = "Redirect /media/* to media.wat2do.io."
  publish = true
  code    = <<-EOT
    function handler(event) {
      return {
        statusCode: 301,
        statusDescription: 'Moved Permanently',
        headers: {
          location: { value: '${local.image_delivery.media_origin}' + event.request.uri.substring(6) },
          'cache-control': { value: 'public, max-age=31536000' },
        },
      };
    }
  EOT
}

# Every page reads its school from the host, so Next renders each one per
# request and marks it no-store. A page's HTML is the same for every visitor of
# that subdomain (sign-in lives in the browser and no page sets a cookie), so
# CloudFront keeps each page for page_minimum_ttl_seconds whatever Next says: a
# minimum TTL above zero overrides no-store. The public browse pages say they
# are fresh for cdn_ttl_seconds and how long CloudFront may answer with their
# last copy after that while it renders the next (frontend/next.config.ts),
# which the maximum TTL allows. The school host and the RSC request headers are
# part of the key, so the server function renders a page per school, not per
# visitor.
resource "aws_cloudfront_cache_policy" "server" {
  name        = "wat2do-web-server"
  min_ttl     = local.discovery_cache.page_minimum_ttl_seconds
  default_ttl = local.discovery_cache.page_minimum_ttl_seconds
  max_ttl     = local.cdn_max_ttl_seconds

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = [
          "x-forwarded-host",
          "rsc",
          "next-router-prefetch",
          "next-router-segment-prefetch",
          "next-router-state-tree",
          "next-url",
        ]
      }
    }
    query_strings_config {
      query_string_behavior = "all"
    }
  }
}

# Public catalog snapshots are the same for every viewer of a school.
resource "aws_cloudfront_cache_policy" "discovery" {
  name        = "wat2do-web-discovery"
  min_ttl     = 0
  default_ttl = local.discovery_cache.cdn_ttl_seconds
  max_ttl     = local.cdn_max_ttl_seconds

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings {
        items = ["school", "resource"]
      }
    }
  }
}

# The API marks a response CloudFront may keep, and for how long, only when it
# is the same for every visitor (rust/src/api/cache_control.rs); every other
# response has no Cache-Control and is never kept (default TTL 0). The
# Authorization header is part of the key, which is also what makes CloudFront
# forward it: a signed-in request never shares a copy with anyone else. The
# school host is part of the key too, and cookies, which no shared response
# reads, are forwarded but not.
resource "aws_cloudfront_cache_policy" "api" {
  name        = "wat2do-web-api"
  min_ttl     = 0
  default_ttl = 0
  max_ttl     = local.api_max_ttl_seconds

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["authorization", "origin", "x-forwarded-host"]
      }
    }
    query_strings_config {
      query_string_behavior = "all"
    }
  }
}

resource "aws_cloudfront_origin_access_control" "s3" {
  name                              = "wat2do-web-s3"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "web" {
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  comment         = "wat2do website"
  price_class     = "PriceClass_100"
  aliases         = [var.domain_name, "*.${var.domain_name}"]

  origin {
    origin_id   = local.server_origin
    domain_name = trimsuffix(trimprefix(aws_lambda_function_url.server.function_url, "https://"), "/")
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 60
    }
  }

  origin {
    origin_id                = local.assets_origin
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_path              = "/_assets"
    origin_access_control_id = aws_cloudfront_origin_access_control.s3.id
  }

  origin {
    origin_id   = local.api_origin
    domain_name = var.api_origin
    custom_header {
      name  = "X-Wat2Do-Origin-Verify"
      value = var.origin_verify_secret
    }
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 60
    }
  }

  default_cache_behavior {
    target_origin_id         = local.server_origin
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = aws_cloudfront_cache_policy.server.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    compress                 = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer.arn
    }
  }

  ordered_cache_behavior {
    path_pattern           = "/media/*"
    target_origin_id       = local.server_origin
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = data.aws_cloudfront_cache_policy.caching_disabled.id
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.media_redirect.arn
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/api/discovery"
    target_origin_id         = local.server_origin
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = aws_cloudfront_cache_policy.discovery.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.none.id
    compress                 = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = setsubtract(local.next_routes, ["/api/discovery"])
    content {
      path_pattern             = ordered_cache_behavior.value
      target_origin_id         = local.server_origin
      viewer_protocol_policy   = "redirect-to-https"
      allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
      cached_methods           = ["GET", "HEAD"]
      cache_policy_id          = data.aws_cloudfront_cache_policy.caching_disabled.id
      origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
      compress                 = true
      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.viewer.arn
      }
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/api/*"
    target_origin_id         = local.api_origin
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = aws_cloudfront_cache_policy.api.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    compress                 = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.api.arn
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/_next/data/*"
    target_origin_id         = local.server_origin
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = aws_cloudfront_cache_policy.server.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    compress                 = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = concat(["/_next/*"], [for pattern in local.public_patterns : "/${pattern}"])
    content {
      path_pattern           = ordered_cache_behavior.value
      target_origin_id       = local.assets_origin
      viewer_protocol_policy = "redirect-to-https"
      allowed_methods        = ["GET", "HEAD", "OPTIONS"]
      cached_methods         = ["GET", "HEAD"]
      cache_policy_id        = data.aws_cloudfront_cache_policy.caching_optimized.id
      compress               = true
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.web.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  lifecycle {
    precondition {
      condition     = length(local.missing_public_patterns) == 0
      error_message = "This copy of the repository has no ${join(", ", local.missing_public_patterns)} in frontend/public, so applying it would take those files off the live site. Run Terraform from a full checkout."
    }
  }
}
