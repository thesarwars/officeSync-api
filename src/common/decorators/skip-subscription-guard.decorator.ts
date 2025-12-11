import { SetMetadata } from '@nestjs/common';

/**
 * Decorator to skip subscription validation
 * Use on routes that should be accessible without active subscription
 * Examples: /onboarding/*, /me, /tenant (POST)
 */
export const SkipSubscriptionGuard = () => SetMetadata('skipSubscriptionGuard', true);
