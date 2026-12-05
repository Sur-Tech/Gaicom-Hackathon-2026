from sqlalchemy import func, select

from src.core import db, registry
from src.seed import pizza_shop


def count(s, model, bid, **where):
    q = select(func.count()).select_from(model).where(model.business_id == bid)
    for k, v in where.items():
        q = q.where(getattr(model, k) == v)
    return s.scalar(q)


def test_pizza_shop_counts():
    bid = pizza_shop.seed()
    with db.session() as s:
        assert count(s, db.Offering, bid) == 12
        assert count(s, db.Supply, bid) == 15
        assert count(s, db.Person, bid, role="supplier") == 2
        assert count(s, db.Person, bid, role="staff") == 4
        assert count(s, db.Person, bid, role="customer") == 10
        assert count(s, db.Job, bid) == 20
        assert count(s, db.Money, bid, direction="out") == 3
        assert count(s, db.Task, bid, kind="compliance") == 2


def test_seed_is_rerunnable():
    pizza_shop.seed()
    bid = pizza_shop.seed()
    with db.session() as s:
        assert s.scalar(select(func.count()).select_from(db.Business)) == 1
        assert s.scalar(select(func.count()).select_from(db.Offering)) == 12
        assert count(s, db.Offering, bid) == 12


def test_every_offering_has_a_recipe_and_every_supply_a_supplier():
    bid = pizza_shop.seed()
    with db.session() as s:
        offering_ids = set(s.scalars(select(db.Offering.id).where(db.Offering.business_id == bid)))
        with_recipe = set(s.scalars(select(db.Recipe.offering_id).where(db.Recipe.business_id == bid)))
        assert offering_ids == with_recipe
        suppliers = set(s.scalars(select(db.Person.id).where(db.Person.role == "supplier")))
        for sup in s.scalars(select(db.Supply).where(db.Supply.business_id == bid)):
            assert sup.supplier_id in suppliers


def test_jobs_have_items_and_some_are_today_and_open():
    bid = pizza_shop.seed()
    with db.session() as s:
        jobs = s.scalars(select(db.Job).where(db.Job.business_id == bid)).all()
        assert all(count(s, db.JobItem, bid, job_id=j.id) > 0 for j in jobs)
        assert any(j.status in ("new", "in_progress") for j in jobs)


def test_some_supplies_start_low():
    bid = pizza_shop.seed()
    with db.session() as s:
        low = s.scalar(select(func.count()).select_from(db.Supply).where(
            (db.Supply.business_id == bid) & (db.Supply.qty_on_hand <= db.Supply.reorder_point)))
    assert low >= 1


def test_config_and_registry():
    bid = pizza_shop.seed()
    with db.session() as s:
        cfg = s.get(db.Business, bid).config
    assert cfg["rules"]["auto_approve_limit"] > 0
    assert "orders" in cfg["enabled_modules"]
    loaded = [m["name"] for m in registry.load(bid)]
    assert loaded and set(loaded) <= set(cfg["enabled_modules"]) & set(registry.available())
