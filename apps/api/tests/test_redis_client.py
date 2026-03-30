import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import redis_client


def setup_function():
    redis_client._memory_store.clear()
    redis_client._event_store.clear()
    redis_client._redis = None


def test_free_user_gets_initial_credits_once_per_user_and_device():
    credits, uploads = redis_client.ensure_defaults("user-1", plan="free", guest_ref="device-1")

    assert credits == redis_client.FREE_PLAN_CREDITS
    assert uploads == 0

    credits_again, uploads_again = redis_client.ensure_defaults("user-1", plan="free", guest_ref="device-1")

    assert credits_again == redis_client.FREE_PLAN_CREDITS
    assert uploads_again == 0


def test_second_account_on_same_device_gets_its_own_free_credits():
    first_credits, _ = redis_client.ensure_defaults("user-1", plan="free", guest_ref="device-1")
    second_credits, _ = redis_client.ensure_defaults("user-2", plan="free", guest_ref="device-1")

    assert first_credits == redis_client.FREE_PLAN_CREDITS
    assert second_credits == redis_client.FREE_PLAN_CREDITS


def test_same_account_on_new_device_gets_no_second_free_grant():
    first_credits, _ = redis_client.ensure_defaults("user-1", plan="free", guest_ref="device-1")
    redis_client.consume_credits("user-1", 7)
    second_credits, _ = redis_client.ensure_defaults("user-1", plan="free", guest_ref="device-2")

    assert first_credits == redis_client.FREE_PLAN_CREDITS
    assert second_credits == max(redis_client.FREE_PLAN_CREDITS - 7, 0)
    assert redis_client._memory_store.get("free_grant:user:user-1") is not None


def test_paid_plan_defaults_to_zero_credits():
    credits, uploads = redis_client.ensure_defaults("paid-user", plan="pro", guest_ref="device-1")

    assert credits == 0
    assert uploads == 0


def test_second_anonymous_user_on_same_device_gets_no_new_free_credits():
    first_credits, _ = redis_client.ensure_defaults("anon-1", plan="anonymous", guest_ref="device-1")
    second_credits, _ = redis_client.ensure_defaults("anon-2", plan="anonymous", guest_ref="device-1")

    assert first_credits == redis_client.FREE_PLAN_CREDITS
    assert second_credits == 0


def test_anonymous_user_then_signup_gets_credits():
    # Anonymous session on device-1
    anon_credits, _ = redis_client.ensure_defaults("anon-1", plan="anonymous", guest_ref="device-1")
    assert anon_credits == redis_client.FREE_PLAN_CREDITS

    # User signs up, getting a new user ID but same device-1
    user_credits, _ = redis_client.ensure_defaults("user-1", plan="free", guest_ref="device-1")
    
    # User should get their 50 credits!
    assert user_credits == redis_client.FREE_PLAN_CREDITS


def test_heals_blocked_user_who_got_zero_credits_previously():
    # Simulate a user who was blocked by the old bug:
    # They have 0 credits, but never claimed their user_grant_key.
    redis_client._set("credits:blocked-user", "0")
    
    # When they check defaults now, they should be healed
    credits, _ = redis_client.ensure_defaults("blocked-user", plan="free", guest_ref="device-1")
    
    assert credits == redis_client.FREE_PLAN_CREDITS
    assert redis_client._memory_store.get("free_grant:user:blocked-user") is not None
