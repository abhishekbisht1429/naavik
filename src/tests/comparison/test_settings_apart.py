"""What tells combinations of settings apart: the settings that vary within a version name them; a version is
what the code, the config file and the leaves present fix, numbered in the order first met."""

from naavik.comparison.settings_apart import settings_apart
from naavik.reporting.summary import ABSENT


def test_with_one_version_the_settings_that_differ_name_the_combinations_and_shared_ones_go():
    apart = settings_apart([{"depth": 1, "kind": "linear"}, {"depth": 2, "kind": "linear"}])

    assert apart.named == ("depth",)
    assert apart.versions == () and apart.version_of == (None, None)
    assert apart.named_in({"depth": 2, "kind": "linear"}) == (("depth", 2),)


def test_another_code_and_the_leaves_it_added_are_one_version_apart_not_settings_to_name_by():
    grown = {"hook.call_every": 1, "hook.quantities[0].key": "iou", "hook.quantities[0].role": "sample"}
    combinations = [{"code": "aaa (snapshot)", "depth": 6, **{name: ABSENT for name in grown}},
                    {"code": "aaa (snapshot)", "depth": 12},
                    {"code": "bbb (snapshot)", "depth": 12, **grown}]

    apart = settings_apart(combinations)

    assert apart.named == ("depth",)
    assert apart.version_of == (0, 0, 1)
    first, second = apart.versions
    assert first.differs == ()
    assert set(second.differs) == {"code", *grown}
    assert dict(second.settings)["code"] == "bbb (snapshot)" and dict(first.settings)["hook.call_every"] == ABSENT


def test_config_grown_without_new_code_is_a_version_too():
    apart = settings_apart([{"depth": 1}, {"depth": 2}, {"depth": 2, "hook.every": 5}])

    assert apart.named == ("depth",)
    assert apart.version_of == (0, 0, 1)
    assert apart.versions[1].differs == ("hook.every",)


def test_a_setting_each_version_fixes_is_said_by_the_version():
    apart = settings_apart([{"code": "aaa", "depth": 6}, {"code": "bbb", "depth": 12}])

    assert apart.named == ()
    assert set(apart.versions[1].differs) == {"code", "depth"}


def test_versions_are_numbered_in_the_order_first_met():
    old, new = {"code": "aaa", "depth": 1}, {"code": "bbb", "depth": 1, "extra": True}

    assert settings_apart([old, new]).version_of == (0, 1)
    assert settings_apart([new, old]).version_of == (0, 1)
    assert dict(settings_apart([new, old]).versions[0].settings)["code"] == "bbb"


def test_equal_numbers_are_one_value_and_nothing_given_is_nothing_apart():
    assert settings_apart([{"lr": 1}, {"lr": 1.0}]).named == ()
    assert settings_apart([]).named == () and settings_apart([]).versions == ()
