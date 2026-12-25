def alpha(a):
    return a + 1


def beta(b):
    return b.upper()


class Gamma:
    def run(self, x):
        return x * 2

    @staticmethod
    def make():
        return Gamma()


def delta():
    return 'd'


async def omega():
    return None
