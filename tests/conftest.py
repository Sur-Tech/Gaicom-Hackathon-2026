import pytest

from src.core import db, events


@pytest.fixture(autouse=True)
def fresh_db(tmp_path):
    """Every test gets its own empty database file and an empty event bus."""
    db.configure(f"sqlite:///{(tmp_path / 'test.db').as_posix()}")
    db.init_db()
    events.clear()
    yield
    events.clear()
    db.engine.dispose()


@pytest.fixture
def business_id():
    with db.session() as s:
        b = db.Business(name="Test Shop", type="pizza_shop",
                        config={"enabled_modules": ["orders", "inventory"], "rules": {"auto_approve_limit": 50}})
        s.add(b)
        s.flush()
        return b.id


@pytest.fixture
def shop():
    """The full demo restaurant (Millburn Slice House), with its modules' handlers loaded."""
    from src.core import registry
    from src.seed import pizza_shop
    bid = pizza_shop.seed()
    registry.load(bid)
    return bid
