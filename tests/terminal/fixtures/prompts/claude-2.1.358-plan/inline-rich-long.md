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

1. Confirm that `hello.py` exists in the **project root** folder.
2. Confirm that `hello.py` is a **regular file** and that `test -f hello.py` succeeds.
3. Check that the name `hello.py` is written in **all lowercase** letters.
4. Check that `ls hello.py` lists the file **exactly once**.
5. Verify that `hello.py` is **not empty** by running `test -s hello.py`.
6. Verify that `wc -l hello.py` reports a **single line**.
7. Make sure that `hello.py` ends with a **trailing newline** after the `print` call.
8. Make sure that `hello.py` is saved as **UTF-8** text that `file hello.py` can identify.
9. Confirm that `hello.py` has **no byte order mark** before the word `print`.
10. Confirm that `hello.py` uses **Unix line endings** with no `\r` characters.
11. Check that the `print` statement starts in the **first column** of the line.
12. Check that `hello.py` contains **no tab** characters, which `grep` can confirm.
13. Verify that no line in `hello.py` has **trailing spaces** after `# greet`.
14. Verify that the string `"hi"` uses **double quotes** as the plan shows.
15. Make sure that the string `"hi"` is **all lowercase** in the source.
16. Make sure that **two spaces** separate the `print` call from its comment.
17. Confirm that the comment reads `# greet` with **one space** after the hash sign.
18. Confirm that `hello.py` calls `print` **exactly once**.
19. Check that `hello.py` has **no import** lines, so `grep import hello.py` finds nothing.
20. Check that `hello.py` defines **no functions**, so the word `def` never appears.
21. Verify that `hello.py` defines **no classes**, so the word `class` never appears.
22. Verify that `hello.py` reads **no input**, so it never calls `input`.
23. Make sure that `hello.py` opens **no files** with the `open` function.
24. Make sure that `hello.py` needs **no network** access to run `print`.
25. Confirm that `python3 --version` shows that a **Python 3** interpreter is available.
26. Confirm that `python3 -m py_compile hello.py` finishes with **no syntax errors**.
27. Remove any `__pycache__` folder that the **compile check** created.
28. Check that `python3 hello.py` starts and finishes **without a traceback**.
29. Check that `python3 hello.py` returns **exit status** `0`.
30. Verify that the **standard output** of `python3 hello.py` contains the word `hi`.
31. Verify that the output is **one line** long when piped into `wc -l`.
32. Make sure that the output is **three bytes** long when piped into `wc -c`, counting `\n`.
33. Make sure that `python3 hello.py` writes **nothing** to `stderr`.
34. Confirm that the output has **no leading space** before `hi`.
35. Confirm that the output has **no trailing punctuation** after `hi`.
36. Check that the comment `greet` does **not appear** in the program output.
37. Check that the output shows **no quote marks** around `hi`.
38. Verify that running `python3 hello.py` **twice** prints the same result both times.
39. Verify that redirecting with `> out.txt` captures the **full greeting** in the file.
40. Delete the temporary `out.txt` file after the **redirect check** is done.
41. Make sure that `python3 hello.py < /dev/null` still prints the **same greeting**.
42. Make sure that running the script by its **absolute path** to `hello.py` also works.
43. Confirm that running `hello.py` from **another directory** gives the same output.
44. Confirm that `python3 -I hello.py` works in **isolated mode** too.
45. Check that `python3 -W error hello.py` raises **no warnings**.
46. Check that running the script leaves **no new files** behind when you compare `ls` output.
47. Verify that `README.md` exists **next to** `hello.py`.
48. Verify that `README.md` is **not empty** by running `test -s README.md`.
49. Make sure that `README.md` mentions the **exact command** `python3 hello.py`.
50. Make sure that `README.md` says the expected output is **the word** `hi`.
51. Confirm that `README.md` spells the file name `hello.py` the **same way** every time.
52. Confirm that `README.md` stays **tiny**, which `wc -l README.md` can show.
53. Check that every **code block** in `README.md` has a closing fence.
54. Check that the command in `README.md` works when **copied and pasted** into `zsh`.
55. Verify that `README.md` does not ask the reader to **install packages** with `pip`.
56. Verify that `hello.py` still has **one line**, which keeps it `small` as the table says.
57. Make sure that the project holds **no extra scripts** besides `hello.py`.
58. Make sure that no **secrets or personal details** appear in `hello.py` or `README.md`.
59. Confirm that `cat hello.py` shows the **same line** as the code block in this plan.
60. Finish by running `python3 hello.py` **one last time** and seeing `hi` on the screen.
