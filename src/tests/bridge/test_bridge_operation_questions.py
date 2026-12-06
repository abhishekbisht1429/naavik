"""An operation that asks its client a question (`Reporter.ask`): it waits,
the question in its record and log, until answered, timed out (its default
taken) or cancelled; a wrong answer, an unknown question and an ended
operation are refused; a client that answers no questions refuses at once."""

import dataclasses
import json
import threading

import pytest

from naavik import events
from naavik.bridge.operations import NoSuchQuestion, OperationEnded, OperationState, Operations
from naavik.launcher.actions.reporting import (
    OperationQuestionAnswered,
    OperationQuestionAsked,
    OperationReporter,
    Question,
    QuestionKind,
    QuestionsNotAnswered,
)
from naavik.launcher.errors import HpcError, NotFound

QUESTION = Question(QuestionKind.CONFIRM_UPLOADS, "Upload 150 GiB?", ("upload", "decline"), "decline",
                    {"known_bytes": 150})


def _failure(error):
    return {"code": type(error).__name__, "message": str(error), "problems": []}


def _start(operations, run):
    prepared = operations.prepare("probe", mission="m1", summary={}, run=run,
                                  outcome=lambda result: result, failure=_failure)
    return operations.start(prepared.prepared, "probe").operation


def _asking(operations, answers: list):
    """An operation asking QUESTION, its answer kept in `answers`; the
    operation's id once its question is in its record."""
    def run(report, cancellation):
        answers.append(report.ask(QUESTION))
        return {"answer": answers[-1]}

    operation = _start(operations, run)
    for _ in range(500):
        if operations.get(operation).question is not None:
            return operation
        threading.Event().wait(0.01)
    raise AssertionError("the question never reached the record")


def _answers_in_log(operations, operation):
    return [events.decode(event) for event in events.EventReader(operations.events(operation)).read().events
            if event.type == "operation.question_answered"]


def test_a_question_waits_in_the_record_until_answered(tmp_path):
    operations, answers = Operations(tmp_path), []
    operation = _asking(operations, answers)
    asked = operations.get(operation).question
    assert (asked["question"], asked["text"], asked["choices"], asked["default"]) == \
        ("confirm_uploads", "Upload 150 GiB?", ["upload", "decline"], "decline")
    assert asked["details"] == {"known_bytes": 150} and asked["answer_by"]

    operations.answer(operation, asked["question_id"], "upload")
    done = operations.wait(operation, 10)
    assert done.state is OperationState.SUCCEEDED and done.result == {"answer": "upload"}
    assert done.question is None and answers == ["upload"]
    assert [(item.answer, item.by) for item in _answers_in_log(operations, operation)] == [("upload", "client")]


def test_an_unanswered_question_takes_its_default_in_time(tmp_path):
    operations, answers = Operations(tmp_path, answer_within=0.3), []
    operation = _asking(operations, answers)
    done = operations.wait(operation, 10)
    assert done.state is OperationState.SUCCEEDED and answers == ["decline"]
    assert [(item.answer, item.by) for item in _answers_in_log(operations, operation)] == \
        [("decline", "timed_out")]


def test_cancelling_an_operation_that_waits_for_an_answer_cancels_it(tmp_path):
    operations, answers = Operations(tmp_path), []
    operation = _asking(operations, answers)
    operations.cancel(operation)
    done = operations.wait(operation, 10)
    assert done.state is OperationState.CANCELLED and answers == []
    assert "waiting for an answer: Upload 150 GiB?" in done.error["message"]
    assert [item.by for item in _answers_in_log(operations, operation)] == ["cancelled"]


def test_wrong_answers_unknown_questions_and_ended_operations_are_refused(tmp_path):
    operations, answers = Operations(tmp_path), []
    operation = _asking(operations, answers)
    question_id = operations.get(operation).question["question_id"]
    with pytest.raises(HpcError, match="not one of"):
        operations.answer(operation, question_id, "maybe")
    with pytest.raises(NoSuchQuestion):
        operations.answer(operation, "another", "upload")
    operations.answer(operation, question_id, "decline")
    operations.wait(operation, 10)
    with pytest.raises(OperationEnded):
        operations.answer(operation, question_id, "upload")
    with pytest.raises(NotFound):
        operations.answer("no-such-operation", question_id, "upload")


def test_a_bridge_that_stopped_while_asking_leaves_an_interrupted_operation_without_a_question(tmp_path):
    operations, answers = Operations(tmp_path), []
    operation = _asking(operations, answers)
    after_restart = Operations(tmp_path).get(operation)
    assert after_restart.state is OperationState.INTERRUPTED and after_restart.question is None
    operations.answer(operation, operations.get(operation).question["question_id"], "decline")
    operations.wait(operation, 10)


def test_a_client_that_answers_no_questions_refuses_to_be_asked():
    with pytest.raises(QuestionsNotAnswered, match="Upload 150 GiB"):
        OperationReporter().ask(QUESTION)


def test_an_answer_must_be_one_of_the_choices_and_so_must_the_default():
    with pytest.raises(HpcError, match="not one of"):
        OperationReporter(asker=lambda question: "maybe").ask(QUESTION)
    with pytest.raises(ValueError, match="default"):
        Question(QuestionKind.CONFIRM_UPLOADS, "?", ("yes",), "no")


@pytest.mark.parametrize("data", [
    OperationQuestionAsked("q1", "confirm_uploads", "Upload?", ["upload", "decline"], "decline", 600.0,
                           {"known_bytes": 3}),
    OperationQuestionAnswered("q1", "upload", "client"),
], ids=lambda data: type(data).__name__)
def test_question_events_round_trip_through_json(data):
    info = events.type_info(data)
    event = events.Event(info.name, info.version, 1, 1, "t", events.RECORDED, dataclasses.asdict(data))
    again = events.Event.from_json(json.loads(json.dumps(event.as_json())))
    assert events.decode(again) == data
