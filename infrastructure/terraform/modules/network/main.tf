##############################################################################
# Network — VPC, subnets, NAT, endpoints, security groups.
#
# The shape: three tiers across two availability zones.
#
#   public   ALB only
#   private  ECS tasks. No route to the internet except through NAT.
#   isolated RDS and ElastiCache. No route to the internet at all, in either
#            direction.
#
# Why three tiers and not two
# ---------------------------
# The usual two-tier split (public/private) puts the database in the same subnet
# as the application, so a compromised task can reach the database *and* the
# internet. Separating them means an exfiltration attempt from the database tier
# has nowhere to send data: there is no NAT route and no internet gateway route
# on the isolated subnets, so it fails at the routing table rather than at a
# security group somebody might widen.
#
# This is also the layer that actually mitigates SSRF. platform.http.AddressPolicy
# is defence in depth; the control that holds is that a task's egress is
# restricted and the metadata service is IMDSv2-only with a hop limit of 1.
##############################################################################

terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
  }
}

locals {
  # Two AZs, not three. Three is the reflex, and for Phase 1 the third adds a NAT
  # gateway (~$32/month plus data processing) and a third RDS standby target for
  # a durability improvement that is immaterial at this size. Revisit when the
  # load tests in brief §73 justify it.
  azs = slice(data.aws_availability_zones.available.names, 0, 2)

  # /20 per subnet: 4091 usable addresses. Generous on purpose — every Fargate
  # task takes an ENI and therefore an address, and resizing a subnet later means
  # recreating it, which means recreating everything in it.
  public_cidrs   = [cidrsubnet(var.vpc_cidr, 4, 0), cidrsubnet(var.vpc_cidr, 4, 1)]
  private_cidrs  = [cidrsubnet(var.vpc_cidr, 4, 2), cidrsubnet(var.vpc_cidr, 4, 3)]
  isolated_cidrs = [cidrsubnet(var.vpc_cidr, 4, 4), cidrsubnet(var.vpc_cidr, 4, 5)]

  tags = merge(var.tags, { Module = "network" })
}

data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_region" "current" {}

##############################################################################
# VPC
##############################################################################

resource "aws_vpc" "main" {
  cidr_block = var.vpc_cidr

  # Both required by RDS and by the VPC endpoints below. Without DNS hostnames an
  # interface endpoint's private DNS does not resolve, and the SDK silently uses
  # the public endpoint through NAT instead — which works, costs egress, and
  # defeats the reason the endpoint exists.
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = merge(local.tags, { Name = "${var.name_prefix}-vpc" })
}

##############################################################################
# Flow logs
#
# To CloudWatch with a 30-day retention. On by default rather than optional:
# after an incident, flow logs are the only record of what talked to what, and
# they cannot be enabled retroactively for the period you need them for.
#
# REJECT and ACCEPT both, because "what did this compromised task try and fail to
# reach" is the question that identifies intent.
##############################################################################

resource "aws_cloudwatch_log_group" "flow_logs" {
  name              = "/aws/vpc/${var.name_prefix}/flow-logs"
  retention_in_days = 30
  kms_key_id        = var.log_kms_key_arn
  tags              = local.tags
}

resource "aws_iam_role" "flow_logs" {
  name = "${var.name_prefix}-vpc-flow-logs"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "vpc-flow-logs.amazonaws.com" }
      Condition = {
        # Confused-deputy protection. Without these, any account's flow-log
        # service could assume this role.
        StringEquals = { "aws:SourceAccount" = var.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:ec2:${data.aws_region.current.name}:${var.account_id}:vpc-flow-log/*" }
      }
    }]
  })
  tags = local.tags
}

resource "aws_iam_role_policy" "flow_logs" {
  role = aws_iam_role.flow_logs.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "logs:CreateLogStream",
        "logs:PutLogEvents",
        "logs:DescribeLogStreams",
      ]
      Resource = "${aws_cloudwatch_log_group.flow_logs.arn}:*"
    }]
  })
}

resource "aws_flow_log" "main" {
  vpc_id                   = aws_vpc.main.id
  traffic_type             = "ALL"
  iam_role_arn             = aws_iam_role.flow_logs.arn
  log_destination          = aws_cloudwatch_log_group.flow_logs.arn
  max_aggregation_interval = 60
  tags                     = local.tags
}

##############################################################################
# Subnets
##############################################################################

resource "aws_subnet" "public" {
  count = length(local.azs)

  vpc_id            = aws_vpc.main.id
  cidr_block        = local.public_cidrs[count.index]
  availability_zone = local.azs[count.index]

  # Explicitly false. The ALB gets its addresses from its own configuration, and
  # nothing else belongs in these subnets — an auto-assigned public IP is how an
  # instance somebody launches "temporarily" becomes internet-reachable.
  map_public_ip_on_launch = false

  tags = merge(local.tags, {
    Name = "${var.name_prefix}-public-${local.azs[count.index]}"
    Tier = "public"
  })
}

resource "aws_subnet" "private" {
  count = length(local.azs)

  vpc_id                  = aws_vpc.main.id
  cidr_block              = local.private_cidrs[count.index]
  availability_zone       = local.azs[count.index]
  map_public_ip_on_launch = false

  tags = merge(local.tags, {
    Name = "${var.name_prefix}-private-${local.azs[count.index]}"
    Tier = "private"
  })
}

resource "aws_subnet" "isolated" {
  count = length(local.azs)

  vpc_id                  = aws_vpc.main.id
  cidr_block              = local.isolated_cidrs[count.index]
  availability_zone       = local.azs[count.index]
  map_public_ip_on_launch = false

  tags = merge(local.tags, {
    Name = "${var.name_prefix}-isolated-${local.azs[count.index]}"
    Tier = "isolated"
  })
}

##############################################################################
# Internet and NAT
##############################################################################

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = merge(local.tags, { Name = "${var.name_prefix}-igw" })
}

# One NAT gateway per AZ when `single_nat_gateway` is false.
#
# The trade is explicit and belongs in a variable rather than in a decision made
# once and forgotten: one NAT is ~$32/month and a single point of failure for all
# egress; two is ~$64/month and survives an AZ loss. Staging runs one, production
# runs two.
resource "aws_eip" "nat" {
  count  = var.single_nat_gateway ? 1 : length(local.azs)
  domain = "vpc"
  tags   = merge(local.tags, { Name = "${var.name_prefix}-nat-${count.index}" })
}

resource "aws_nat_gateway" "main" {
  count = var.single_nat_gateway ? 1 : length(local.azs)

  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id

  # The IGW route must exist before a NAT gateway in that subnet is usable, and
  # Terraform cannot infer the ordering from the arguments.
  depends_on = [aws_internet_gateway.main]

  tags = merge(local.tags, { Name = "${var.name_prefix}-nat-${count.index}" })
}

##############################################################################
# Routing
##############################################################################

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  tags   = merge(local.tags, { Name = "${var.name_prefix}-rt-public" })
}

resource "aws_route" "public_internet" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main.id
}

resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

# One route table per private subnet, so each can point at the NAT gateway in its
# own AZ. A shared table would send half the traffic across an AZ boundary, which
# is both slower and billed as cross-AZ transfer.
resource "aws_route_table" "private" {
  count  = length(local.azs)
  vpc_id = aws_vpc.main.id
  tags   = merge(local.tags, { Name = "${var.name_prefix}-rt-private-${local.azs[count.index]}" })
}

resource "aws_route" "private_nat" {
  count = length(local.azs)

  route_table_id         = aws_route_table.private[count.index].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = var.single_nat_gateway ? aws_nat_gateway.main[0].id : aws_nat_gateway.main[count.index].id
}

resource "aws_route_table_association" "private" {
  count          = length(aws_subnet.private)
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[count.index].id
}

# The isolated tier's route table has NO 0.0.0.0/0 route, deliberately. That
# absence is the control: local VPC traffic routes implicitly, and everything
# else has nowhere to go. Data cannot leave this tier towards the internet even
# if a security group is later widened by mistake.
resource "aws_route_table" "isolated" {
  vpc_id = aws_vpc.main.id
  tags = merge(local.tags, {
    Name    = "${var.name_prefix}-rt-isolated"
    Comment = "No internet route by design"
  })
}

resource "aws_route_table_association" "isolated" {
  count          = length(aws_subnet.isolated)
  subnet_id      = aws_subnet.isolated[count.index].id
  route_table_id = aws_route_table.isolated.id
}

##############################################################################
# VPC endpoints
#
# S3 as a gateway endpoint, the rest as interface endpoints.
#
# Two reasons, and cost is the lesser one. Media traffic to S3 through NAT is
# billed per gigabyte processed, and for a product storing photos and video that
# is the largest avoidable line on the bill.
#
# The security reason matters more: with these in place the tasks reach AWS APIs
# without leaving the VPC, so the NAT egress rule can be narrow. Without them,
# every task needs broad outbound HTTPS to reach Secrets Manager and ECR — and a
# broad egress rule is what makes an SSRF or a compromised dependency useful to
# an attacker.
##############################################################################

resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${data.aws_region.current.name}.s3"
  vpc_endpoint_type = "Gateway"

  # Attached to the private tables (tasks reach S3) and the isolated table (RDS
  # writes automated backups to S3, and cannot reach it any other way).
  route_table_ids = concat(aws_route_table.private[*].id, [aws_route_table.isolated.id])

  tags = merge(local.tags, { Name = "${var.name_prefix}-vpce-s3" })
}

locals {
  # secretsmanager: the task reads its own configuration at startup.
  # ecr.api + ecr.dkr + s3(above): pulling an image. All three are needed —
  #   ecr.api authorises, ecr.dkr serves the manifest, and the layers live in S3.
  #   Missing the S3 endpoint is the classic cause of "pull works in the public
  #   subnet and times out in the private one".
  # logs: the awslogs driver ships stdout.
  # kms: decrypting a secret and a log group.
  # monitoring: CloudWatch metrics from the OTel collector sidecar.
  interface_endpoints = [
    "secretsmanager",
    "ecr.api",
    "ecr.dkr",
    "logs",
    "kms",
    "monitoring",
  ]
}

resource "aws_security_group" "vpc_endpoints" {
  name        = "${var.name_prefix}-vpce"
  description = "Interface VPC endpoints. Accepts HTTPS from the private tier only."
  vpc_id      = aws_vpc.main.id
  tags        = merge(local.tags, { Name = "${var.name_prefix}-vpce" })
}

resource "aws_vpc_security_group_ingress_rule" "vpc_endpoints_https" {
  security_group_id            = aws_security_group.vpc_endpoints.id
  description                  = "HTTPS from ECS tasks"
  referenced_security_group_id = aws_security_group.tasks.id
  from_port                    = 443
  to_port                      = 443
  ip_protocol                  = "tcp"
}

# The web tier pulls its image and reads its secrets through the same endpoints.
resource "aws_vpc_security_group_ingress_rule" "vpc_endpoints_https_web" {
  security_group_id            = aws_security_group.vpc_endpoints.id
  description                  = "HTTPS from the web tier tasks"
  referenced_security_group_id = aws_security_group.web_tasks.id
  from_port                    = 443
  to_port                      = 443
  ip_protocol                  = "tcp"
}

resource "aws_vpc_endpoint" "interface" {
  for_each = toset(local.interface_endpoints)

  vpc_id              = aws_vpc.main.id
  service_name        = "com.amazonaws.${data.aws_region.current.name}.${each.value}"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = aws_subnet.private[*].id
  security_group_ids  = [aws_security_group.vpc_endpoints.id]
  private_dns_enabled = true

  tags = merge(local.tags, { Name = "${var.name_prefix}-vpce-${each.value}" })
}

##############################################################################
# Security groups
#
# Written as separate rule resources rather than inline blocks. Inline
# ingress/egress inside aws_security_group is authoritative, so a rule added by
# any other means is silently reverted on the next apply — and, worse, two
# modules both managing one group's inline rules will fight, each apply undoing
# the other. The separate resources compose.
#
# Every rule carries a description. It is optional to AWS and load-bearing for a
# human reading the console during an incident, when "why is 5432 open to this"
# is the question.
##############################################################################

# ---- ALB: the only group reachable from the internet
resource "aws_security_group" "alb" {
  name        = "${var.name_prefix}-alb"
  description = "Application load balancer. The only internet-facing group."
  vpc_id      = aws_vpc.main.id
  tags        = merge(local.tags, { Name = "${var.name_prefix}-alb" })
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTPS from the internet"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

# Port 80 is open only to be redirected. The listener returns a 301 and forwards
# nothing, which is why this is not a plaintext exposure — but somebody typing
# http:// still needs to arrive somewhere rather than time out.
resource "aws_vpc_security_group_ingress_rule" "alb_http_redirect" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTP from the internet, redirected to HTTPS by the listener"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 80
  to_port           = 80
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "alb_to_tasks" {
  security_group_id            = aws_security_group.alb.id
  description                  = "To ECS tasks"
  referenced_security_group_id = aws_security_group.tasks.id
  from_port                    = 8080
  to_port                      = 8090
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "alb_to_web_tasks" {
  security_group_id            = aws_security_group.alb.id
  description                  = "To the Next.js web tier"
  referenced_security_group_id = aws_security_group.web_tasks.id
  from_port                    = 3000
  to_port                      = 3000
  ip_protocol                  = "tcp"
}

# ---- ECS tasks
resource "aws_security_group" "tasks" {
  name        = "${var.name_prefix}-tasks"
  description = "ECS tasks. No inbound except from the ALB."
  vpc_id      = aws_vpc.main.id
  tags        = merge(local.tags, { Name = "${var.name_prefix}-tasks" })
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_alb" {
  security_group_id            = aws_security_group.tasks.id
  description                  = "From the load balancer only"
  referenced_security_group_id = aws_security_group.alb.id
  from_port                    = 8080
  to_port                      = 8090
  ip_protocol                  = "tcp"
}

# Egress is enumerated, not "allow all".
#
# This is the SSRF control that actually holds. platform.http.SafeHttpClient
# checks resolved addresses in application code and documents that it cannot
# defeat DNS rebinding; these rules are why that residual risk is acceptable —
# a task can reach 443 and the data tier, and nothing else.
resource "aws_vpc_security_group_egress_rule" "tasks_https" {
  security_group_id = aws_security_group.tasks.id
  description       = "HTTPS: AWS APIs via endpoints, plus outbound webhooks and link previews"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "tasks_to_postgres" {
  security_group_id            = aws_security_group.tasks.id
  description                  = "PostgreSQL"
  referenced_security_group_id = aws_security_group.database.id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "tasks_to_redis" {
  security_group_id            = aws_security_group.tasks.id
  description                  = "Redis (TLS)"
  referenced_security_group_id = aws_security_group.cache.id
  from_port                    = 6379
  to_port                      = 6379
  ip_protocol                  = "tcp"
}

# DNS to the VPC resolver. Needed because egress is enumerated: without it, name
# resolution fails and every outbound call fails in a way that looks like a
# network outage rather than a missing rule.
resource "aws_vpc_security_group_egress_rule" "tasks_dns_udp" {
  security_group_id = aws_security_group.tasks.id
  description       = "DNS to the VPC resolver"
  cidr_ipv4         = var.vpc_cidr
  from_port         = 53
  to_port           = 53
  ip_protocol       = "udp"
}

resource "aws_vpc_security_group_egress_rule" "tasks_dns_tcp" {
  security_group_id = aws_security_group.tasks.id
  description       = "DNS over TCP, for responses above 512 bytes"
  cidr_ipv4         = var.vpc_cidr
  from_port         = 53
  to_port           = 53
  ip_protocol       = "tcp"
}

# The web tier's server side calls the API and the realtime gateway directly over
# the VPC (Cloud Map names, see the compute module) rather than back out through
# the public ALB. 8080-8081 only: the workers' management port is not reachable.
resource "aws_vpc_security_group_ingress_rule" "tasks_from_web" {
  security_group_id            = aws_security_group.tasks.id
  description                  = "API and realtime from the web tier's server side"
  referenced_security_group_id = aws_security_group.web_tasks.id
  from_port                    = 8080
  to_port                      = 8081
  ip_protocol                  = "tcp"
}

# ---- Web tier (apps/web, apps/admin, apps/creator-studio)
#
# Its own group rather than a second port on `tasks`, because the web tier's
# reachable set is much smaller: it talks to the API and the realtime gateway and
# to nothing else. Sharing `tasks` would hand every Next.js server — the most
# exposed code in the system, rendering attacker-supplied content — a direct route
# to PostgreSQL and Redis, which it has no reason to hold.
resource "aws_security_group" "web_tasks" {
  name        = "${var.name_prefix}-web-tasks"
  description = "Next.js web tier tasks. Inbound from the ALB only; outbound to the API tier and AWS endpoints."
  vpc_id      = aws_vpc.main.id
  tags        = merge(local.tags, { Name = "${var.name_prefix}-web-tasks" })
}

resource "aws_vpc_security_group_ingress_rule" "web_tasks_from_alb" {
  security_group_id            = aws_security_group.web_tasks.id
  description                  = "Next.js from the load balancer only"
  referenced_security_group_id = aws_security_group.alb.id
  from_port                    = 3000
  to_port                      = 3000
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "web_tasks_to_api" {
  security_group_id            = aws_security_group.web_tasks.id
  description                  = "API (8080) and realtime gateway (8081)"
  referenced_security_group_id = aws_security_group.tasks.id
  from_port                    = 8080
  to_port                      = 8081
  ip_protocol                  = "tcp"
}

# HTTPS inside the VPC only (the interface endpoints), plus S3 through the gateway
# endpoint's prefix list for image layers. No internet egress: nothing on the web
# tier's server side calls a third party, so an SSRF there reaches nothing outside.
resource "aws_vpc_security_group_egress_rule" "web_tasks_endpoints" {
  security_group_id = aws_security_group.web_tasks.id
  description       = "HTTPS to interface VPC endpoints (ECR, Secrets Manager, logs, KMS)"
  cidr_ipv4         = var.vpc_cidr
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "web_tasks_s3" {
  security_group_id = aws_security_group.web_tasks.id
  description       = "HTTPS to S3 via the gateway endpoint (ECR image layers)"
  prefix_list_id    = aws_vpc_endpoint.s3.prefix_list_id
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "web_tasks_dns_udp" {
  security_group_id = aws_security_group.web_tasks.id
  description       = "DNS to the VPC resolver (Cloud Map names included)"
  cidr_ipv4         = var.vpc_cidr
  from_port         = 53
  to_port           = 53
  ip_protocol       = "udp"
}

resource "aws_vpc_security_group_egress_rule" "web_tasks_dns_tcp" {
  security_group_id = aws_security_group.web_tasks.id
  description       = "DNS over TCP, for responses above 512 bytes"
  cidr_ipv4         = var.vpc_cidr
  from_port         = 53
  to_port           = 53
  ip_protocol       = "tcp"
}

# ---- Data tier
resource "aws_security_group" "database" {
  name        = "${var.name_prefix}-database"
  description = "RDS PostgreSQL. Reachable from the task tier only."
  vpc_id      = aws_vpc.main.id
  tags        = merge(local.tags, { Name = "${var.name_prefix}-database" })
}

resource "aws_vpc_security_group_ingress_rule" "database_from_tasks" {
  security_group_id            = aws_security_group.database.id
  description                  = "PostgreSQL from ECS tasks"
  referenced_security_group_id = aws_security_group.tasks.id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}

# No egress rule at all, and that is deliberate rather than an omission. A
# database initiating an outbound connection is either a misconfiguration or an
# exfiltration attempt; there is no legitimate case. Automated backups reach S3
# through the gateway endpoint, which is routing rather than a security-group
# egress rule.

resource "aws_security_group" "cache" {
  name        = "${var.name_prefix}-cache"
  description = "ElastiCache Redis. Reachable from the task tier only."
  vpc_id      = aws_vpc.main.id
  tags        = merge(local.tags, { Name = "${var.name_prefix}-cache" })
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_tasks" {
  security_group_id            = aws_security_group.cache.id
  description                  = "Redis from ECS tasks"
  referenced_security_group_id = aws_security_group.tasks.id
  from_port                    = 6379
  to_port                      = 6379
  ip_protocol                  = "tcp"
}
