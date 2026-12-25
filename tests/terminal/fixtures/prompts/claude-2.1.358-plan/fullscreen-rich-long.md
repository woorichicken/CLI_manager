# Plan: greet

Use **bold** and `inline code`, see [the docs](https://example.com/docs) and *notes*. 한글 줄도 하나 넣는다: 파일을 만들고 다시 읽는다.

1. Create `hello.py`:
   ```python
   print("hi")  # greet
   ```
2. Check it
   - [ ] runs with python3 hello.py
   - [x] prints <hi> & nothing else

| File | Why it is there | Size |
|---|---|---|
| hello.py | says hi to the person who runs it from a shell | small |
| README.md | tells how to run it | tiny |

> Quoted note: keep it short.

---

Done when it prints hi.

3. Confirm that `hello.py` exists in the **project root** after it is created.
4. Confirm that `hello.py` is a **regular file** and not a directory.
5. Open `hello.py` and verify that it holds **exactly one** line of code.
6. Verify that the line calls `print` with a **single** argument.
7. Verify that the string passed to `print` is **exactly** `"hi"`.
8. Check that the comment `# greet` follows the call on the **same line**.
9. Check that there are **two spaces** before the `#` in `hello.py`.
10. Make sure that `hello.py` contains **no import** statements.
11. Make sure that `hello.py` defines **no functions** of its own.
12. Make sure that `hello.py` defines **no classes** of its own.
13. Verify that `hello.py` ends with a **trailing newline** character.
14. Verify that `hello.py` has **no trailing blank lines** beyond its final `\n`.
15. Check that `hello.py` is saved as **UTF-8** so that `python3` reads it cleanly.
16. Check that `hello.py` has **no byte order mark** before the word `print`.
17. Confirm that the file uses **Unix line endings** rather than `\r\n`.
18. Confirm that `hello.py` contains **no tab** characters, including `\t` in the source.
19. Run `python3 --version` to confirm that a **Python 3** interpreter is available.
20. Run `python3 hello.py` and confirm that it **starts without errors**.
21. Verify that `python3 hello.py` exits with status **zero**.
22. Verify that the standard output of `python3 hello.py` is **exactly** `hi` followed by a newline.
23. Verify that the standard error of `python3 hello.py` is **completely empty**.
24. Check that the output has **no leading space** before `hi`.
25. Check that the output has **no trailing space** after `hi`.
26. Confirm that the output is **lowercase** and reads `hi`, not `Hi`.
27. Confirm that the output carries **no quotation marks** around `hi`.
28. Confirm that the comment text `greet` **never appears** in the output.
29. Pipe the output through `wc -l` and verify that it reports **one** line.
30. Pipe the output through `wc -c` and verify that it reports **three** bytes.
31. Run `python3 hello.py` **twice** and confirm that both runs print `hi`.
32. Run `python3 hello.py > out.txt` in a **temporary directory** and confirm that the file holds `hi`.
33. Run the script from **another directory** by passing the full path of `hello.py` to `python3`.
34. Run `python3 -I hello.py` and confirm that **isolated mode** prints the same text.
35. Run `python3 -W error hello.py` and confirm that **no warnings** are raised.
36. Run `python3 -m py_compile hello.py` and confirm that the file **compiles cleanly**.
37. Remove any `__pycache__` directory that the **compile check** left behind.
38. Run `python3 hello.py extra` and confirm that the **extra argument** is ignored.
39. Run `python3 hello.py < /dev/null` and confirm that the script **does not wait** for input.
40. Verify that running `hello.py` creates **no new files** next to it.
41. Verify that running `hello.py` leaves its own **contents unchanged**.
42. Confirm that `hello.py` needs **no third-party packages** installed with `pip`.
43. Confirm that `hello.py` reads **no environment variables** such as `HOME`.
44. Confirm that `hello.py` opens **no network connections** when `python3` runs it.
45. Check that `README.md` exists **next to** `hello.py`.
46. Check that `README.md` shows the command `python3 hello.py` in **plain sight**.
47. Check that `README.md` states that the **expected output** is `hi`.
48. Verify that the command copied from `README.md` works **as written** in a shell that has `python3`.
49. Verify that `README.md` stays **tiny**, as the table says, when measured with `wc -c`.
50. Verify that `README.md` mentions **no features** that `hello.py` does not have.
51. Confirm that `README.md` names the file **exactly** `hello.py`, with matching case.
52. Read `README.md` once for **spelling mistakes**, especially around the word `python3`.
53. Check that any code block in `README.md` has its **closing fence** of three `` ` `` characters.
54. List the directory with `ls -A` and confirm that only the **intended files** were added.
55. Confirm that no **backup files** ending in `~` were left behind.
56. Confirm that no file such as `out.txt` from testing remains in the **project root**.
57. Make sure that `hello.py` holds **no secrets** such as a `token` or a password.
58. Make sure that `hello.py` holds **no personal details** beyond the greeting `hi`.
59. Read `hello.py` back after writing it and compare it with the **planned snippet** that uses `print`.
60. Tick the box for `python3 hello.py` only after the command has **actually run**.
61. Tick the box for the `<hi>` output only after the **real output** has been compared.
62. Report the result of `python3 hello.py` with its **exact output**, including any failure.
